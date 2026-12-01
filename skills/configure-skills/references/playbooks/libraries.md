# Install third-party skill libraries

## Set up

The plugin ships AgentLayer-authored skills only. For community-maintained skill libraries, defer to **[skills.sh](https://skills.sh)** — a cross-agent skill registry (Claude Code, Codex, Cursor, Copilot, Windsurf) maintained by Vercel Labs. One CLI, registry-tracked versions, symlink-based installs so upstream updates propagate automatically.

The install command is:

```bash
cd "$HOME_DIR"
bunx skills add <owner/repo> -a claude-code -y
```

What that does:
- `-a claude-code` — target Claude Code's skill format only
- `-y` — skip confirmation prompts (we already asked via `AskUserQuestion`)
- Default install (no `-g`) → project-scope, lands in `$HOME_DIR/.claude/skills/` because that's the current `cwd`
- Symlinks by default → upstream updates propagate via the skills.sh CLI's own update flow without re-walking this section

### 1 — Pick libraries

`AskUserQuestion` (**multi-select**):

> **Which third-party skill libraries to install?**
> Installed via [skills.sh](https://skills.sh) into `<HOME>/.claude/skills/`. Each library's upstream LICENSE travels with the install.
>
> - ☐ **`aaron-he-zhu/seo-geo-claude-skills`** (Apache-2.0) — 20-skill SEO + GEO library: `content-quality-auditor` (80-item CORE-EEAT audit), `seo-content-writer`, `content-refresher`, `domain-authority-auditor`, and more.
> - ☐ **`coreyhaines31/marketingskills`** (check upstream LICENSE) — 23 marketing playbooks: CRO, SEO, copy, analytics, experiments, pricing, launches, ads, social.

If nothing ticked, return to Step 1.

### 2 — Per-library install

For each ticked library:

```bash
cd "$HOME_DIR" && bunx skills add <owner/repo> -a claude-code -y
```

Capture the CLI's output. On success it lists the skills it installed and the destination paths. On failure (network, cache permission, missing repo) — surface the error to the user, suggest manual `bunx skills list <owner/repo>` to verify the repo + permissions, and move on to the next ticked library.

### 3 — Show what landed

After all installs, run:

```bash
ls -la "$HOME_DIR/.claude/skills/" | grep -v '^total' | tail -n +2
```

And for each newly-installed skill, show its LICENSE provenance:

```bash
for sym in "$HOME_DIR/.claude/skills"/*; do
  if [ -L "$sym" ]; then
    target=$(readlink "$sym")
    license_line=$(test -f "$target/../LICENSE" && head -1 "$target/../LICENSE" || echo "(no LICENSE at upstream root)")
    echo "$(basename "$sym")  →  $target"
    echo "    license: $license_line"
  fi
done
```

(skills.sh installs as symlinks, so `readlink` reveals where the underlying clone lives in the skills.sh cache — useful for the user to inspect or `git pull` manually.)

### 4 — Update / uninstall semantics

- **Update an installed library**: re-run `bunx skills add <owner/repo> -a claude-code -y` from `$HOME_DIR`. skills.sh pulls latest upstream into its cache; the symlink in `<HOME>/.claude/skills/` keeps pointing at the same path, so the freshness shows immediately.
- **Uninstall a library**: `bunx skills remove <owner/repo> -a claude-code` (if supported), or fall back to deleting the symlinks: `rm "$HOME_DIR/.claude/skills/<skill-name>"`. The skills.sh cache stays; that's fine — it's reusable.
- **List installed**: `bunx skills list` from `$HOME_DIR`.

### 5 — Trust model

> By installing a third-party library you're accepting that its skill bodies execute in your session with your `permissions.allow` grants. skills.sh maintains a leaderboard and metadata but does not vet skill behavior. Treat each `bunx skills add` like a package install — read the LICENSE, scan the SKILL.md files, prefer libraries that pin versions / have active maintenance.

### 6 — Summary

Print per library: install status + symlink path + upstream LICENSE first-line. Remind the user the symlink means upstream changes flow through on next `bunx skills add` of the same repo (or whenever skills.sh's CLI runs its update cycle).

## Remove

for each library the operator names (list them with `bunx skills list` from `$HOME_DIR`), follow step 4's uninstall.
