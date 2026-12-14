# GitHub pack

## Set up

Gives the agent GitHub access through nineteen MCP tools. Reads: list and view PRs and issues, review threads, diffs, and failing GitHub Actions runs with their failed-step logs. `github_fast_forward` fast-forwards the operator's local checkouts during sync, strictly forward-only, reporting rather than resolving anything dirty, diverged, or held by a worktree. Writes: open, edit, comment on and label issues (with screenshots or videos), open a PR from a pushed branch, replace a PR's title or description, edit your own comments, and draft a review as your pending review, which nobody else sees until you submit it on GitHub. The `engineer` skill's PR playbooks and the `adversarial-review` skill run on these tools. Nothing merges, closes, submits a review, re-runs a workflow, or edits someone else's comment. The walk grants every tool except `github_pr_create`, which always asks; the token decides what a write may do, and a call the token isn't allowed gets a message naming the permission to add.

**Why tokens, not `gh auth login`:** the tools shell out to `gh` from inside the MCP server (which runs outside the Claude Code sandbox, where `gh`'s keychain TLS would otherwise fail), and a fine-grained token reaches the repos of **one** owner (an org or a user) only, while a `gh` login holds one active account at a time. So the tokens live in `.state/secrets/.env`, one per owner, and every tool picks the one for the repo it is called on:

1. `GITHUB_TOKEN_<OWNER>`: the owner's login uppercased, hyphens as underscores (`my-org` → `GITHUB_TOKEN_MY_ORG`).
2. `GITHUB_TOKEN`: optional catch-all for any owner without a key of its own (a single-owner home, or a classic token).
3. Neither: the operator's own `gh auth login`, if they have one (`github_fast_forward` skips that repo instead).

Each is a **secret**, so it follows the same editor-fill rule as every other credential.

> **Never prompt for the token value in chat.** A PAT is a credential; pasting it touches the transcript and the Anthropic API. This walk grants tool permissions, ensures `.state/secrets/.env` exists, and surfaces one `GITHUB_TOKEN_<OWNER>=` line per owner + minting steps. The user fills the values in their editor.

**(1) Grant the GitHub tool permissions.** Add these nineteen to `permissions.allow` via §E (not `github_pr_create`, which init lists in `permissions.ask`):

- `mcp__plugin_agentlayer_agent__github_fast_forward`
- `mcp__plugin_agentlayer_agent__github_pr_list`
- `mcp__plugin_agentlayer_agent__github_pr_view`
- `mcp__plugin_agentlayer_agent__github_pr_comments`
- `mcp__plugin_agentlayer_agent__github_pr_diff`
- `mcp__plugin_agentlayer_agent__github_pr_checks`
- `mcp__plugin_agentlayer_agent__github_run_list`
- `mcp__plugin_agentlayer_agent__github_run_view`
- `mcp__plugin_agentlayer_agent__github_run_log`
- `mcp__plugin_agentlayer_agent__github_issue_list`
- `mcp__plugin_agentlayer_agent__github_issue_view`
- `mcp__plugin_agentlayer_agent__github_sweep`
- `mcp__plugin_agentlayer_agent__github_issue_create`
- `mcp__plugin_agentlayer_agent__github_issue_comment`
- `mcp__plugin_agentlayer_agent__github_issue_update`
- `mcp__plugin_agentlayer_agent__github_pr_update`
- `mcp__plugin_agentlayer_agent__github_pr_update_branch`
- `mcp__plugin_agentlayer_agent__github_comment_update`
- `mcp__plugin_agentlayer_agent__github_review_draft`

And add to `permissions.deny` (§E deny helper), so GitHub is reached only through these tools and never through `gh` in the agent's own shell:

```json
["Bash(gh)", "Bash(gh *)"]
```

The tools are the capability surface: each exposes what the pack chose to expose, under the token picked for that repo, and a shell `gh` would skip both. Deny wins over `ask` and `allow` in every permission mode. Nothing in the plugin runs `gh` from the shell; the MCP server's own `gh` calls run outside Bash and are untouched. The operator's own terminal is unaffected. A prefix rule doesn't catch `/opt/homebrew/bin/gh` or a script that calls gh, but such a call gets no token either: the secrets store is unreadable from the shell, and the sandbox breaks `gh`'s TLS.

**(2) Surface the PAT minting steps.** `AskUserQuestion`:

> **Activate GitHub?**
> Grants the `github_pr_*` / `github_issue_*` / `github_run_*` tool permissions, plus `github_fast_forward` — which fast-forwards your local checkouts' default branches during `/agentlayer:sync` (forward-only; never resolves a dirty, diverged, or worktree-held branch). Writes (issues, a PR's title and description) work only where your token allows them. Opening a PR asks you every time. Denies `gh` in the agent's own shell, so GitHub goes through these tools. Ensures `.state/secrets/.env` exists. You add one token line per repo owner via your editor after this completes. Until you do, the tools use your own `gh auth login` if you have one, and `github_fast_forward` reports the repo as not configured.
>
> - Yes — grant permissions + ensure placeholder
> - Skip (no permission grant, no placeholder)

If yes, **check `gh` before granting anything** — every tool in this pack shells out to it, so activating without it produces a pack that grants cleanly and then throws `gh CLI not found on PATH` the first time it's called:

```bash
command -v gh >/dev/null 2>&1 || echo "GH_MISSING"
```

On `GH_MISSING`, say so plainly and let the operator choose — don't silently proceed and don't hard-stop, since the PAT steps below are still worth doing while they're here:

> ⚠️ **`gh` isn't on your PATH.** Every GitHub-pack tool shells out to it, so they'll error until it's installed. It doesn't ship with Claude Code or this plugin — on macOS: `brew install gh` (needs [Homebrew](https://brew.sh)), otherwise [cli.github.com](https://cli.github.com).
>
> - Continue anyway — grant permissions + mint the PAT now, install `gh` after
> - Stop here — come back to `/agentlayer:configure-skills` once `gh` is installed

Then list the owners behind the configured checkouts, so the operator knows how many tokens to mint. For each path in `AGENT_CODE_PATH` and `AGENT_GIT_REPOS` (from `$SETTINGS_FILE` → `env`):

```bash
git -C "<path>" remote get-url origin
```

Take the owner out of each GitHub remote (`git@github.com:<owner>/<repo>.git` or `https://github.com/<owner>/<repo>`), dedupe, and map each to its key (`my-org` → `GITHUB_TOKEN_MY_ORG`). With no checkouts configured, ask which owners' repos the agent will read. One owner can use `GITHUB_TOKEN` instead; say so.

Then surface these steps verbatim, once per owner:

1. Open [GitHub → Settings → Developer settings → Fine-grained tokens](https://github.com/settings/tokens?type=beta).
2. **Generate new token.** Set **Resource owner** to that owner (your org, or your own account; self-approval is instant if you own the org). A fine-grained token reaches one owner's repos only, so repeat these steps for each owner.
3. **Repository access:** select the specific repos (or all repos under that owner) — keep it as tight as the work needs.
4. **Permissions → Repository permissions.** For reading, all **Read-only**: **Pull requests** · **Issues** · **Metadata** (required) · **Actions** · **Contents** · **Commit statuses**. For writes, raise only what the agent should do in that owner's repos: **Issues: Read and write** to open, edit, comment on and label issues; **Pull requests: Read and write** to change a PR's title or description. Attaching screenshots or videos needs nothing more on the token; the person behind it needs the Write role on the repo. A token with only the reads keeps the pack read-only.
   - **Actions (Read)** is the one that covers workflow **runs**, logs, and artifacts — that's what "did this PR build pass / debug the red build" needs.
   - There is **no Checks permission** for fine-grained PATs — check runs are a GitHub App capability, absent from the docs' repository-permission list, so a PAT can never read them. Don't send the operator hunting for it. `gh pr checks` fails with such a token wherever CI reports as check runs (GitHub Actions does), so `github_pr_checks` reads the head commit's Actions jobs (under **Actions**) and commit statuses (under **Commit statuses**) instead, and says so in its note. A check run another GitHub App posts, such as a review bot's, can't be listed that way; **Commit statuses** doesn't change that, it adds only the apps that post statuses.
   - Do **NOT** add **Workflows** — despite the name, that permission grants *write* access to the `.github/workflows/*.yml` files (editing the CI definitions), which the agent never does. `Actions: Read` is the correct one for reading run status.
   - **Contents (Read)** is what `git fetch` authenticates against, so `github_fast_forward` (sync step 0) needs it — and `github_pr_diff` too, since a PR diff returns file content. Without it both fail while the PR, issue, and run tools keep working fine. Verified against a live org: three different states all surface as `403` on the git endpoint — a PAT awaiting org approval, an approved PAT missing `Contents`, and (as `404 Repository not found`) a repo the token can't see at all. The status code won't tell you which, but **one probe will**: a pending token can only read *public* resources, so if the PR/issue tools return private data the token is already approved and `Contents` is the thing missing. `Contents: Read` grants no ability to push: that takes `Contents: Read and write`, which the agent never needs.
5. Generate, copy the `github_pat_…` value.
6. Ensure the secret store exists (§D.1) and add one line per owner in your editor, named for the owner:
   ```
   GITHUB_TOKEN_MY_ORG=github_pat_...
   GITHUB_TOKEN_MY_LOGIN=github_pat_...
   ```
   `GITHUB_TOKEN=` is optional: it covers any owner without a line of its own.

**No token, already signed in?** For an owner with no key and no `GITHUB_TOKEN`, the `gh`-based tools use the operator's own `gh auth login` instead (`github_fast_forward` skips that repo). The per-owner token stays the recommended setup for anyone reviewing code.

**Writes.** A token can never do more than its owner's role on the repo: opening and labelling issues needs at least Triage, and attaching files or editing a PR needs Write. Labels and milestones must exist before a tool can apply them (`gh issue create --label` fails on an unknown label), so point the operator at the repo's Labels and Milestones pages. Attachments take png, jpg, gif, webp, svg, mp4, mov or webm, up to 10 MB each, and need `gh` 2.99.0 or later (`gh --version`); text such as a log goes in the issue body.

**Codex, when the home runs it.** If `<HOME>/.codex/hooks.json` exists, run the `codex_setup` MCP tool after the grants. It turns each `Bash(…)` deny into a `forbidden` rule in `.codex/rules/agentlayer.rules`, so `gh` is blocked in a Codex session too; Codex has no per-tool allow list, so the tool grants need nothing there. Skip it in a home that never opted into Codex: a later Codex wiring reads the deny from the settings on its own.

**(3) Repo defaulting (no config needed).** When a `github_*` call omits `repo`, the agent derives `owner/repo` from the `origin` remote of `AGENT_CODE_PATH`, then the first `AGENT_GIT_REPOS` entry — the same codebase pair init writes. An explicit `owner/repo` argument always wins. So scope each owner's token to whatever those paths point at (plus any repo you'll name explicitly).

**(4) Summary:**

```
✅ GitHub pack activated.

Tool permissions granted:  github_pr_list, github_pr_view, github_pr_comments, github_pr_diff,
                           github_pr_checks, github_run_list, github_run_view, github_run_log,
                           github_issue_list, github_issue_view, github_sweep, github_fast_forward,
                           github_issue_create, github_issue_comment, github_issue_update, github_pr_update,
                           github_pr_update_branch, github_comment_update, github_review_draft
Asks every time:           github_pr_create  (from init's permissions.ask)
Denied:                    Bash(gh), Bash(gh *)  (GitHub goes through the tools)
Secret lines to add:       GITHUB_TOKEN_<OWNER> per owner, e.g. GITHUB_TOKEN_MY_ORG  (add to .state/secrets/.env)
                           GITHUB_TOKEN  optional, for any owner without its own line
Default repo:              resolved from AGENT_CODE_PATH / AGENT_GIT_REPOS; override per-call with repo="owner/repo"

Mint one fine-grained PAT per owner: read-only PRs·Issues·Metadata·Actions·Contents (NOT Workflows; no Checks exists),
plus Read and write on Issues · Pull requests only for the writes you want,
An org that holds fine-grained tokens for approval: a classic token under that owner's key instead,
with repo, read:org, read:user and user:email, and an expiry date. It reaches every repo your account can.
add each to <HOME>/.state/secrets/.env — never paste one into chat. Relaunch Claude Code to load them.
Requires the `gh` CLI on PATH (`brew install gh`).
```

## Remove

- Revoke the GitHub tool grants from `permissions.allow` (§E remove helper): `github_pr_list`, `github_pr_view`, `github_pr_comments`, `github_pr_diff`, `github_pr_checks`, `github_run_list`, `github_run_view`, `github_run_log`, `github_issue_list`, `github_issue_view`, `github_sweep`, `github_fast_forward`, `github_issue_create`, `github_issue_comment`, `github_issue_update`, `github_pr_update`, `github_comment_update`, `github_review_draft`. Always-on core stays.
- Note: this also disables `sync` step 0, so the code checkouts stop being fast-forwarded (the rest of the sync chain is unaffected).
- `AskUserQuestion`: "Also remove the GitHub tokens from `.state/secrets/.env`?" (Yes/No). If yes, tell the user to delete `GITHUB_TOKEN` and every `GITHUB_TOKEN_<OWNER>` line in their editor (§D.1 — Claude can't edit the gated file). If no, leave them (harmless once the perms are revoked).
- `AskUserQuestion`: "Let the agent run `gh` in its own shell again?" (No, keep it denied (Recommended) / Yes). Only on yes, remove `Bash(gh)` and `Bash(gh *)` from `permissions.deny` (§E deny helper, remove), then run `codex_setup` if `<HOME>/.codex/hooks.json` exists so Codex's forbidden rule goes too; removing a deny widens what the agent can run, so it is never the default.
- The operator's `gh auth login` is theirs: `gh auth logout` ends it.
