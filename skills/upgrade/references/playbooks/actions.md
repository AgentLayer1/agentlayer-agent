# Actions (Steps 2–4)

## Step 2 — Parse + coalesce the Upgrade actions

From the selected entries, collect every `### Upgrade` action line. Each is:

```
- `<kind>: <severity>` — <note>
```

- **kinds:** `deps` · `settings` · `template/<file>` · `file` · `script` · `skill` · `manual`
- **severity:** `required` · `mandatory` · `optional` · `additive` · `none`

Coalesce across the selected releases (latest wins; the goal is the *current*
template state, not a replay of every intermediate edit):

- **deps** — collapse to a single `bun install` if any release requires it.
- **settings** — union of all named `permissions.allow` / hook / env entries.
- **template/&lt;file&gt;** — dedupe by file; reconcile each file **once** against its
  *current* template. Severity = the strictest seen (mandatory beats optional).
- **file (additive)** — dedupe by path.
- **script** — keep **one per version** (these are version-pinned, not coalesced):
  each `script: <severity>` runs the migration at `skills/upgrade/scripts/<version>.ts`.
  Run them in ascending version order in Step 4.
- **skill** — dedupe by skill name, in release order. Each runs in Step 7, before the
  closing sync: the skill named first in the note (`self-review`, …), with the note as its
  reason.
- **manual** — collect and surface to the user at the end (these are notes the
  skill cannot automate; never silently skip them).

Ask the baseline what it would change, too. This writes nothing:

```bash
bun "$PLUGIN_ROOT/skills/init/scripts/home-baseline.ts" --home "$HOME_DIR"
```

Build a short plan and show it to the user before touching anything:

```
Upgrade vBASELINE → vINSTALLED (N releases)
  deps:      bun install (new: pg, foo)              [auto]
  settings:  +2 permissions                          [auto]
  files:     +1 new rule (.claude/rules/python.md)   [auto]
  script:    run scripts/1.2.0.ts (what it changes)  [auto, required]
  AGENTS.md: 1 new section "Upgrades"                 [auto, mandatory]
  SOUL.md:   1 changed section "Writing Style"        [ask]
  baseline:  +48 blocks, sandbox ON, 1 value of yours changes   [auto]
```

The `baseline` line comes from that dry run: how many entries `settings.fill` adds, and under it, by
name, a sandbox it switches on (`fill.sandbox.enabled`), every `overrides` value with theirs and the
home's, and every `newDenies` entry. Add what `remove`, `retiredGrants` and `statusLine` would change,
and leave the line out when all of them are empty.

## Step 3 — Back up first

Snapshot every HOME file the plan will touch, before any write. `.gitignore`,
`.claude/settings.json` and `.claude/settings.local.json` are always in it: Step 4's baseline
reconcile may change them on any run.

```bash
DATA_DIR="$HOME_DIR/.state"
TS=$(date +%Y%m%d-%H%M%S)
BACKUP="$DATA_DIR/updates/${BASELINE:-init}-to-${INSTALLED}-${TS}"
mkdir -p "$BACKUP"
# for each file in the plan that exists:
#   mkdir -p "$BACKUP/$(dirname REL)"; cp "$HOME_DIR/REL" "$BACKUP/REL"
```

A `script:` action's note names the files its migration moves or rewrites — snapshot those
too, even though migrations keep their own backup.

Tell the user the backup path. The baseline and the Codex wiring each report a `restore` line as well, which puts
back the settings and Codex files they changed; the `.gitignore` is in this folder.

## Step 4 — Execute (auto for mandatory/additive/deps; ask for optional)

**deps** — runs when a release requires it, and regardless of flags when
`$PLUGIN_ROOT/node_modules` is missing, the normal state of a marketplace version
folder right after `/plugin update`. Call `run_upgrade` with
`{ install: true, pluginRoot: "<PLUGIN_ROOT>" }`, the real path substituted. The running
server may still be the previous version's, from its own folder; `pluginRoot` points the
install at the copy this skill loaded from, which the tool accepts only when it is the
server's own root or a sibling version folder of it. It runs `bun install` outside the Bash
sandbox, which can't write bun's cache, and can take several minutes while the postinstall
downloads Chromium.

On `ok: false`, or when `run_upgrade` isn't available (the server didn't start, or it is a
version without `install`), **stop**: show the `message` and `stderr`, do not stamp the
baseline, and hand the operator this command, then re-run the upgrade, which finds the work
done and stamps:

```bash
( cd "$PLUGIN_ROOT" && bun install )
```

Never hand the install over and carry on as if it ran: the stamp would wait on a turn that may
never come, and the home stays "upgrade ready" for good.

**script** — run each version's migration via the `run_upgrade` MCP tool,
in ascending version order, **after the backup (Step 3)** and after any `deps`
install above. Call `run_upgrade` with `{ version: "<x.y.z>" }` for each
`script:` action. The tool runs the migration outside the Bash sandbox (so it can
write the deny-gated paths) and returns a JSON report — surface it in Step 6. A
`found: false` result means the script was pruned / already applied; note it and
move on (not an error). If a migration returns `ok: false`, **stop**: show the
error + stderr, do not stamp the baseline past that version, and tell the user to
fix and re-run. Migrations are idempotent, so a re-run after a partial failure is
safe. An entry of the report that carries an `ask` is something the migration left for
the operator to decide (a section they edited, a home with no recorded base): put each
one to them with the file and heading it names, and apply their answer by hand. (If `deps` ran or MCP-server code changed this session, the running server
still holds old code — see Step 7's restart ordering; `run_upgrade` is part
of the server, so a deps/code change means restart **before** the script can run.)

**1.4.0's questions** — a job a 1.3 tab may still be running makes `run_upgrade { version: "1.4.0" }`
answer `ok: false`, naming it and the time its tab will have given up on it, having changed nothing.
Only that tab can stop its agent, so nothing cuts it off: tell the operator "`<name>` is running; the
upgrade waits until it ends, or until <time>." and run the upgrade again then. A run its tab already gave
up on folds into the job book as idle, its last line `error: lost before the 1.4.0 upgrade`.

Sessions open during the upgrade still run old code, which can write the old decks or the old capture
queue after the move. Once it's done, tell the operator to restart their open sessions, and run the
upgrade again if its report lists a conflict naming a root deck (`.state/proposals.json`,
`notes.json`, `notices.json`) or `.state/capture-pending…jsonl`.

Then ask once whether to prune old upgrade backups, keeping the newest 10 folders in
`.state/updates/`. This run makes a backup of its own first, which takes one of the 10, so count
from the tenth folder. Count what it would free, so the question carries the numbers:

```bash
( cd "$DATA_DIR/updates" 2>/dev/null && ls -1dt -- */ | tail -n +10 | tr '\n' '\0' | xargs -0 du -sk 2>/dev/null | awk '{ kb += $1; n += 1 } END { printf "%d folders, %.0f MB\n", n, kb / 1024 }' )
```

Show it as "Prune N old upgrade backups (M MB), keeping the newest 10?". With nothing past the newest
10, skip the question. Pass the answers together as
`options: { pruneBackups: true|false }`. Loose files in `updates/` and
this run's own backups are never pruned.

**settings (mandatory)** — merge the named entries into `$HOME_DIR/.claude/settings.json`, except
an entry naming a path on this machine (an absolute folder, as an older release's code-root action
names), which goes to `$HOME_DIR/.claude/settings.local.json`. Claude Code reads the two as one
(lists combine, a local value wins), so an entry already in either file counts as present. Read
the target, add only entries **not already present**
(union + dedupe the named array — `permissions.allow`, `permissions.additionalDirectories`,
`sandbox.filesystem.allowWrite`, whichever the action names; create the key when absent;
never reorder or remove existing entries; a scalar the action names, a top-level key like
`bashEditDiffEnabled` or an `env.<KEY>`, is set only when absent so an operator's own value
stays; never touch operator keys like `hooks`/`theme`/`env` unless an action names them).
Write back valid JSON. Idempotent:
re-running adds nothing. Never add a `Skill(agentlayer:<name>)` grant or MCP tool grant whose name is retired (the
maps in `src/shared/retired-skills.ts`), whatever an older release's action names.

**init baseline (always)** — call `run_upgrade` with `{ baseline: true, options: { backup: "<BACKUP>" }
}`, Step 3's folder as its full path; on the same-version path, which has no Step 2 or 3, run Step 2's
dry run first and show its `baseline` line, then leave `options` out and the call makes its own folder.
Do it before the two wirings below: they read the settings it completes, so after them a new rule would
reach Codex and Antigravity one upgrade late. Init writes a home's `.gitignore`, its Claude settings and
its status line once, and no template merge touches them, so a home that missed an entry would stay
behind forever. The `.gitignore` gap loses data: without `!.state/knowledge.json` the compile cursor
never enters history, and a restored home's next compile re-ingests everything. The call never waits on a
CHANGELOG block, so a home that skipped releases still converges. It runs outside the sandbox, which
can't write `.claude/`. Never merge any of it by hand.

It adds only what the home's own two settings files lack of the baseline in init's settings playbook,
which says how an operator lifts an entry. It renames retired grants, deletes keys an earlier release
wrote, and re-points a status line of the agent's that names another checkout, which a version-pinned
plugin cache leaves behind on every release. Every other value is kept. It copies both files into a
`baseline-…` folder inside Step 3's before writing, and `settings.backup` names it, so the upgrade still
leaves one folder. A run that finds nothing missing writes nothing.

In its `report`:

- **`settings.written`** names the files it changed; `[]` means the home was current. `settings.fill`,
  `settings.remove`, `settings.retiredGrants` and `settings.statusLine` say what changed, for Step 6.
- **`settings.restore`** is one line that puts both files back, for the operator's own terminal. Print it in Step
  6 word for word, in a fenced block, and say to keep it until this home has opened and worked: it is the way
  back if Claude Code won't open here, when no agent can run to help. It also undoes anything changed in those
  files since, so it isn't for later. On native Windows it runs in Git Bash.
- **`settings.newDenies`** are the added denies the operator's user settings don't have, so nothing
  blocked them here before. Name them in Step 6 with the way out: move one to the home's
  `permissions.ask` or `allow`, since a deleted one comes back on the next upgrade.
- **`settings.overrides`** are the single values the home now sets that the operator's user settings set
  otherwise, `user` and `home` beside each `key`. The home's win in it, so one can loosen a stricter
  choice of theirs (`sandbox.autoAllowBashIfSandboxed`, `cleanupPeriodDays`). Name every one in Step 6
  with the way back: put their value in the home's `.claude/settings.local.json`, which is then kept.
- **`settings.fill.sandbox`** lists the hosts and write folders the home adds to the operator's own,
  which widens a shorter list of theirs, and the switches it turns on. On Linux and WSL it leaves
  `failIfUnavailable` out, so there a sandbox that can't start only warns: say so, with the packages it
  needs (`bubblewrap`, `socat`). Name each in Step 6 with the way out: delete a host from the home's
  `settings.json` and it stays out, except the two PyPI hosts and `~/.cache/uv`, which come back.
- **`settings.userProblem`** says why the operator's own `~/.claude/settings.json` couldn't be read, else
  `null`. Carry it as a `manual:` note: until they fix the file, its rules protect nothing anywhere, and
  `newDenies` and `overrides` above were compared with nothing.
- **`settings.userTrafficKill`** is `true` when `~/.claude/settings.json` sets
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` for every home on the machine, which hides `/design`,
  artifacts and Remote Control: never write that file; carry a `manual:` note telling the operator to
  delete the line.
- **`gitignore`** is what it added or rewrote there.
- **`identity`**: `current` needs nothing. `mismatch` means `version.json` records another plugin, so this is
  not this agent's home and nothing was written: stop and tell the operator which plugin it names.
  `unreadable` means it didn't parse; restore it from the brain repo.

On `ok: false`, show the `stderr` and stop before the wirings. A home settings file that doesn't parse,
or holds the wrong kind of value where the message says, is the usual cause, and then nothing was
written. A `message` about which arguments to pass, with no `stderr`, means this session's server started
before the plugin changed: have them relaunch and re-run. When the tool isn't available, hand the
operator the same run for their own terminal, both real paths substituted:

```bash
( bun "<plugin root>/skills/init/scripts/home-baseline.ts" --home "<home>" --write )
```

**codex wiring (always, when applicable)** — this home runs Codex when either holds:
`$HOME_DIR/.codex/hooks.json` exists, or this session itself runs under Codex (the `<skill>` block
wrapper; no agent context or tools yet is the symptom of an unwired home), so a home first run from Codex
is wired then. When it holds, generate or regenerate the hooks and the `[mcp_servers.agentlayer]`
registration in `$HOME_DIR/.codex/config.toml` so both point at the checkout that just loaded (a
version-pinned plugin cache moves on every release; under Claude Code that is Claude's copy of the
plugin, which Codex runs the hooks and the server from, its own plugin cache carrying only the skills and
the status line). Call the `codex_setup` MCP tool with `refreshPluginCopy: true` and, when Step 3 ran,
`backup: "<BACKUP>"`; it runs the generator outside the shell sandbox, which under Codex is the only way
to write the workspace's read-only `.codex/` directory. The tool then brings Codex's copy of the plugin
current: when the registration check finds it stale (an older version, or skill text changed since), it
runs `codex plugin remove` and `codex plugin add` itself, and `copyRefresh` lists what ran. A step that
failed stops the rest; put it and every step after it in the Step 6 report as a `manual:` note, since a
failed add leaves Codex with no copy of the plugin. With the copy current, the tool turns the agent's
status line on in the operator's own Codex config, saved by Codex itself, unless they chose another;
don't ask first. When its `message` says something about the status line, carry that sentence into the
Step 6 report. When the tool is unavailable, the generator runs from the shell, which refreshes nothing,
so the preflight's `stale-copy` commands go in that `manual:` note instead:

```bash
bun "$PLUGIN_ROOT/skills/init/scripts/codex-setup.ts" --home "$HOME_DIR" --write --check
```

The generator also fills missing home-level `model` and `model_reasoning_effort` keys with
`gpt-6.3-astra` and `high`, and a missing `project_doc_max_bytes` with `65536`, so a manual past
Codex's default 32,768-byte read is not cut. When Codex's model catalog lists a larger window than the
home model's default, it fills `model_context_window` and `model_auto_compact_token_limit` too, unless the home sets either. Each existing home-level value is preserved (a home still on the
old default is moved once by a migration script: `gpt-6.1-sol` by 1.0.3, `gpt-6.2-sol` by 1.4.0). This applies to previously
wired homes as well as new ones and takes precedence over the user's global Codex defaults;
report the resulting pair in Step 6. The user-global paste note no longer recommends a reasoning
effort derived from Claude, and recommends a model only to a user config still set to a past
home default: its block then carries `model = "gpt-6.3-astra"` marked `# replaces`, which goes in
the Step 6 `manual:` note with the rest. If Astra is unavailable to the operator, help them choose an available
model and set it in the home config.

The generator also writes the home's permission posture from its Claude settings (a
`[permissions.agentlayer]` profile that denies every read those deny, plus each read block of the
operator's user-level Claude settings or Codex profile that lies wholly apart from the folders the agent
works in, since Codex applies one profile and never theirs beside it, makes `.git` writable, and lists
the code path and `additionalDirectories` as workspace roots) and `.codex/rules/agentlayer.rules` (one
prompt rule per `Bash(…)` entry in `permissions.ask`, and one forbidden rule per `Bash(…)` entry in
`permissions.deny`), it mirrors any MCP server a pack registered in `$HOME_DIR/.mcp.json` (the Xcode
pack's `xcode`), and any server there Claude has approved, into its own `[mcp_servers.<name>]` table,
which is how a server set up before this home ran Codex reaches it on this run, and it adds a `[tui]`
status line (model with reasoning, directory, branch, approval mode, context used) and a `[skills]`
budget of 10,000 tokens for the per-turn skills catalog (Codex's 2% default trims the plugin's
descriptions) to a home that has neither; an operator's own values are kept. A home that carries the
legacy `sandbox_mode` keys makes the generator refuse, naming them: remove them, the profile carries the
sandbox. Codex is asked to accept the new config first, and one it refuses is never written; when it couldn't be asked, `notes` says so. The files it
replaces are copied, and the report's `restore` line puts them back: print it in Step 6 like the
baseline's. Carry each line of `notes` there too, as a `manual:` note: one can name blocks of the
operator's that this home leaves out, or the larger context window. A refusal (`ok: false`, its message
in `stderr`) never fails the upgrade: quote the message as a `manual:` note in Step 6 and continue;
nothing was written. The profile replaces the sandbox the home ran under, and an escalation prompt no
longer lifts it, so a directory the agent writes that is neither the home nor the code path belongs in
`settings.local.json`'s `permissions.additionalDirectories` before the next run. Then generate the
user-level note and carry its path and every block it holds (the keys, among them the context window read
from Codex's model catalog cache, and when the user config lacks them a profile and a rules file) into
the Step 6 report as a `manual:` note; the plugin writes nothing else at user level. The home needs none
of it but the telemetry export switches (`otel`), which Codex ignores in a project config; the rest is
for Codex sessions outside one:

```bash
DATA_DIR="$HOME_DIR/.state"
bun "$PLUGIN_ROOT/skills/init/scripts/codex-user-config.ts" --home "$HOME_DIR" --out "$DATA_DIR/updates/codex-user-config.md"
```

On native Windows (Git Bash, where `uname -s` starts with `MINGW` or `MSYS`) the step runs
the same way; add one line to the report that Codex on Windows is unverified (the wiring is
shaped to parse under the PowerShell Codex uses there, but the agent's skills are bash).

`hooks.changed: true` means the hook commands are new or moved and Codex does not trust them
yet: carry the re-trust line into the Step 6 report, and for a first wiring add the two
install lines the operator still owes if the plugin is not installed in Codex yet (Step 0b's check reports it as `not-installed`)
(`codex plugin marketplace add <plugin checkout or marketplace>` then
`codex plugin add agentlayer@<marketplace>`) and the folder-trust prompt on first launch. Never drop it. An untrusted hook does not run at
all, silently under `codex exec`, which is a home that stops capturing its Codex sessions.

**antigravity (always, when `agy` is installed)** — Antigravity loads the plugin in place from the
checkout its user-level `~/.gemini/config/plugins.json` names, so a release reaches it with nothing
regenerated in the home. What can drift is user-level: the manifest entry (a moved or recloned
checkout) and the CLI settings (new denies, a new code folder). When `agy --version` answers,
regenerate the paste-ready note:

```bash
bun "$PLUGIN_ROOT/skills/init/scripts/antigravity-user-config.ts" --home "$HOME_DIR" --out "$DATA_DIR/updates/antigravity-user-config.md"
```

Its report says `manifest` (`current`, `missing` or `add-entry`) and the `settings` keys the user
file lacks. Unless the manifest is `current` and no settings key is missing, add one `manual:` line
to the Step 6 report naming the note; otherwise stay silent. Never edit either user-level file.

**file (additive)** — copy the template to its HOME destination **only if absent**:

```bash
# e.g. cp "$PLUGIN_ROOT/templates/rules/python.md" "$HOME_DIR/.claude/rules/python.md"
```

Never overwrite an existing file in this step (additive = new files only). A concept
article is the exception to "only if absent": it follows the concept rule below, which
also offers additions to a home article of the same name.

**template/&lt;file&gt; — section-aware merge.** Map template → HOME destination:

| Template | HOME destination |
|---|---|
| `templates/AGENTS.md` | `AGENTS.md` (the operating manual) |
| `templates/CLAUDE.md` | `.claude/CLAUDE.md` (the Claude Code bridge) |
| `templates/SOUL.md` | `SOUL.md` |
| `templates/IDENTITY.md` | `IDENTITY.md` |
| `templates/rules/<x>.md` | `.claude/rules/<x>.md` |
| `templates/knowledge/concepts/<x>.md` | `knowledge/concepts/<x>.md` |

If `AGENTS.md` is missing when you reach a template merge, stop and surface it rather than
merging into another file.

**Before the first merge into `AGENTS.md`, run the stale auto-mode check** (the built-in
invariant at the end of Step 5, in [baseline](baseline.md)). If it reports `stale`, say so now and offer to pause: under auto
mode, a Write or Edit to `AGENTS.md` may be classified until the operator refreshes their
block, and it is better they fix that before the merges than discover it mid-merge. Continue
on their say-so either way.

`USER.md` and `knowledge/user/*` are pure operator data — **never** reconciled here.

**Concept articles get an offer, never a merge.** A `template/knowledge/concepts/<x>.md`
line (or a `file:` line naming one) is handled by name, whatever the home's copy has become:

- **The home has no `knowledge/concepts/<x>.md`** → copy the template there with
  `{{INIT_DATE}}` set to today, and add its bullet under `## Concepts` in
  `knowledge/index.md` when it isn't there yet, worded as init's index block words it
  (`skills/init/references/playbooks/scaffold.md`).
- **The home's copy is empty (0 bytes)** → the operator opted out of that seed, as init
  documents; leave it and say nothing.
- **The home has one** (still the seed, or rewritten by the compile, or written by the
  operator under the same name) → read both and list what the shipped article says that
  the home's doesn't cover: a section, a rule, an example, matched by meaning rather than
  by line. Offer each addition on its own y/n, placed in the home article's section that
  fits it (else appended as a new section). Nothing in the home's article is removed,
  reworded or reordered, and its frontmatter stays except `updated`, which moves to today
  when anything lands. Nothing new to offer → say nothing about that article.

The home's article is the operator's knowledge, so the shipped text is a source of
additions, never a replacement.

**`IDENTITY.md`'s preamble and its `## Who` section are never reconciled either.** They
hold the agent's persona — name, kind, vibe, emoji, avatar — which is the operator's,
not the plugin's. Reconciling them would fight every operator who refined their agent's
vibe at init and every operator who renamed their agent, and the avatar line can't
survive a round trip through a diff anyway (it's a markdown link, so "the value of the
field" is ambiguous). Skip both; reconcile IDENTITY's other sections normally. The
trade-off is deliberate and matches `USER.md`: a future release that adds a field to
`## Who` reaches new homes only, and existing ones are told in the release's `manual`
note rather than edited under them.

**Know which lines are the operator's before merging.** A home line the current template
lacks is either the old template's own wording (safe to replace) or something the operator
wrote (never to be lost). Only the templates as they stood at the home's baseline can tell
the two apart, so materialize them, then run the drift lever against both:

```bash
DATA_DIR="$HOME_DIR/.state"
BASE_TPL=""
if [ -d "$DATA_DIR/template-base" ]; then
  BASE_TPL="$DATA_DIR/template-base"
elif [ -n "$BASELINE" ] && git -C "$PLUGIN_ROOT" rev-parse -q --verify "refs/tags/v$BASELINE" >/dev/null 2>&1; then
  BASE_DIR=$(mktemp -d "${TMPDIR:-/tmp}/template-base-XXXXXX")
  git -C "$PLUGIN_ROOT" archive "v$BASELINE" templates | tar -x -C "$BASE_DIR" && BASE_TPL="$BASE_DIR/templates"
fi
echo "base=${BASE_TPL:-<none>}"
DRIFT="$PLUGIN_ROOT/skills/self-review/scripts/template-drift.ts"
if [ -n "$BASE_TPL" ]; then
  bun "$DRIFT" --home "$HOME_DIR" --plugin "$PLUGIN_ROOT" --base "$BASE_TPL"
else
  bun "$DRIFT" --home "$HOME_DIR" --plugin "$PLUGIN_ROOT"
fi
```

Each `homeOnlyLines` entry names its section. `inBase: true` is the old template's wording;
`inBase: false` is the operator's. With no base (`base: null`, a home older than this
snapshot on an install without the plugin's git tags), treat every home-only line as the
operator's.

Merge algorithm (per file):

1. Read the current template (T) and the home file (H).
2. Split each into a preamble (text before the first `##`) + sections keyed by their
   `##` heading text.
3. Resolve any `{{TOKENS}}` in T the same way the existing H resolved them (e.g.
   `{{KNOWLEDGE_REL}}`, `{{PROJECTS_REL}}`, `{{PLATFORM}}`, `{{SHELL}}` — read the
   values straight from H's corresponding lines — the token is the value only, so on
   `- **Shell:** zsh, Homebrew at `/opt/homebrew`.` the value ends before the period). In
   `.claude/CLAUDE.md`,
   `{{KNOWLEDGE_IMPORT}}` / `{{PROJECTS_IMPORT}}` are the roots as the bridge imports them
   (`../knowledge`, or an absolute path) — read them from H's own `@` lines. If a token
   can't be resolved with confidence, leave that line as-is in H and flag it for the user.

   **`{{AGENT_NAME}}` resolves from the home's `IDENTITY.md`, not from the plugin.**
   Read the `- **Name:**` field of `$HOME_DIR/IDENTITY.md` and substitute it into T
   before diffing. This is what keeps a renamed agent renamed: an operator who called
   their agent something else gets template updates phrased in *their* agent's name, so
   the diff shows the substance that actually changed and never proposes reverting the
   name. That field is the canonical display name everywhere (it's what the dashboard
   reads), so it is the only source consulted. If it's missing or still holds a literal
   `{{AGENT_NAME}}`, fall back to the plugin's own name and flag it.

   `{{AGENT_EMOJI}}` and `{{AGENT_AVATAR}}` need no rule here: they appear only in the
   preamble and `## Who`, which this step never reaches.
4. For each section in T:
   - **Not in H** → NEW. Mandatory: add it (placed after its template-neighbor, else
     appended). Optional: show it and ask.
   - **In H, content differs** → CHANGED. Build the merged section: T's section, plus every
     operator line of H's section (the drift output's `inBase: false` lines, or all of
     them with no base) carried in at the same place relative to its neighbors. Lines with
     `inBase: true` are dropped. Mandatory: write the merge and show the diff in the
     summary, **except** when a carried line reads like an edited copy of a line T
     rewrote (same opening words) or there was no base: then show that section's merge
     and ask, because the operator's edit and the release's rewrite need a person to pick.
     Optional: show the merge and ask y/n. Never replace a section wholesale.
   - **Identical** → skip.
5. **Sections in H but not in T are operator additions** (e.g. a personal
   "Sibling Agent" block, extra "Operational Rules"). **Preserve them verbatim,
   in place. Never delete or reorder them.**
6. Reassemble preserving H's section order; updated sections change in place, genuinely
   new template sections append.

Show each merge as a unified diff before writing. Mandatory merges apply
automatically (with the diff in the summary); optional merges wait for y/n.

**manual** — print each manual note for the user to handle by hand; do not stamp the
baseline past a release with an unaddressed manual step unless the user confirms.

### Gate: no `{{TOKEN}}` may survive a merge

Token resolution in step 3 is yours to perform, so nothing mechanical proves you did
it. A missed `{{AGENT_NAME}}` doesn't fail loudly — it sits in the operator's operating
manual and identity files and loads into every session from then on. Check before
stamping anything:

```bash
grep -rn '{{[A-Z_]*}}' "$HOME_DIR"/{AGENTS,SOUL,IDENTITY}.md "$HOME_DIR/.claude/CLAUDE.md" "$HOME_DIR/.claude/rules" "$HOME_DIR/knowledge/concepts" 2>/dev/null
```

Any hit means a merge wrote a template placeholder verbatim. **Restore those files from
the Step 3 backup, fix the resolution, and re-run the merge** — do not hand-patch the
token and carry on, because a token you resolved wrongly in one section was probably
resolved wrongly in the others too. Do not stamp the baseline until this is clean.

Next: Step 5 in [baseline](baseline.md).
