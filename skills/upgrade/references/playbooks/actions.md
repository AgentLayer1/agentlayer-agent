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

Every home also gets the settings each one carries, whatever the releases say. See what that would change;
this writes nothing:

```bash
bun "$PLUGIN_ROOT/skills/init/scripts/home-baseline.ts" --home "$HOME_DIR"
```

And see what earlier releases left behind, with `run_upgrade` and `{ leftovers: "list" }`, which changes nothing:
`retired` are files in `.state/` nothing reads any more, `backups` the home's own backups past the newest ten. With no
tool to call, leave them for the next upgrade.

Build a short plan and show it to the user before touching anything:

```
Upgrade vBASELINE → vINSTALLED (N releases)
  deps:      bun install (new: pg, foo)              [auto]
  settings:  +2 permissions                          [auto]
  files:     +1 new rule (.claude/rules/python.md)   [auto]
  script:    run scripts/1.2.0.ts (what it changes)  [auto, required]
  AGENTS.md: 1 new section "Upgrades"                 [auto, mandatory]
  SOUL.md:   1 changed section "Writing Style"        [ask]
  baseline:                                           [auto]
    <each line of `changes`, as printed>
  deletes for good:                                   [ask]
    <each path of `retired` and `backups`>
```

Leave `baseline` out when `changes` is empty, and `deletes for good` when both lists are.

**Ask before deleting**, when either list has a path, since nothing brings one back: "Delete these N leftovers for
good?" (`AskUserQuestion` under Claude Code; plain text under Codex), and wait for the answer. On a yes, clear them now,
before Step 3 makes this run's own backup, so what goes is what they saw: `run_upgrade` with `{ leftovers: "clear" }`.
Anything else, or a wish to keep one of them, leaves them all, and the upgrade goes on. Report what it returns in
Step 6, each path of `failed` with its `problem`; a failure here stops nothing. Never delete anything in `.state/`
yourself.

## Step 3 — Back up first

Snapshot every HOME file the plan will touch, before any write, and `.gitignore` always: Step 4's baseline may
add to it on any run. The baseline and the Codex wiring copy the other files they change themselves, beside this
folder in `.state/updates/`.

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

Tell the user the backup path.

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

**init baseline (always)** — call `run_upgrade` with `{ baseline: true }`, before the two wirings below, which read
the settings it completes. It adds what the home's own `.gitignore` and two settings files lack of what every home
carries (the lists are in init's settings playbook) and keeps every value the operator set. A home that skipped
releases catches up, and a second run changes nothing. Never merge any of it by hand.

Its `report` is written to be shown. Carry these into Step 6 word for word:

- **`changes`**: what it did, a line each, with the way back where there is one.
- **`manual`**: what only the operator can fix. Never write their own settings file yourself.
- **`restore`**, in a fenced block: the line that puts the old settings back, for their own terminal (Git Bash on
  Windows), for when Claude Code won't open here and no agent can help. It also undoes anything changed in
  those files since, so it is for the first day, not for later.

On `ok: false`, show the `stderr`, which says what to fix, and stop before the wirings. A `message` about which
arguments to pass, with no `stderr`, means this session's server started before the plugin changed: have them
relaunch and re-run. When the tool isn't available, hand the operator the same run for their own terminal, both
real paths substituted:

```bash
( bun "<plugin root>/skills/init/scripts/home-baseline.ts" --home "<home>" --write )
```

**codex wiring (always, when applicable)** — this home runs Codex when `$HOME_DIR/.codex/hooks.json` exists, or when
this session itself runs under Codex (the `<skill>` block wrapper; no agent context or tools yet is the symptom of
an unwired home). Then call `codex_setup` with `refreshPluginCopy: true`. It regenerates the home's `.codex/` from its
Claude settings and this checkout, whose path moves with every release of a version-pinned plugin cache, after
asking Codex to accept the new config. It then brings Codex's own copy of the plugin current; don't ask first.

Carry into Step 6:

- each line of `notes`, and `restore` in a fenced block, word for word;
- the home's `model` and `model_reasoning_effort`. If the operator can't use that model, help them choose another
  and set it in the home's config;
- every step of `copyRefresh` that failed or was skipped, as a `manual:` note: a failed add leaves Codex with no
  copy of the plugin;
- a restart of open Codex sessions, whenever `mcp.changed` is `true`;
- the re-trust line, whenever `hooks.changed` is `true` (below).

A refusal (`ok: false`) wrote nothing and never fails the upgrade: quote its `stderr` as a `manual:` note and go on. When
the tool isn't available, run the generator from the shell, or, under Codex, whose shell can't write `.codex/`, hand
the operator the line for their own terminal, in a `( … )` with both real paths. It refreshes no copy, so the
preflight's `stale-copy` commands join the `manual:` note:

```bash
bun "$PLUGIN_ROOT/skills/init/scripts/codex-setup.ts" --home "$HOME_DIR" --write
```

A folder the agent writes that is neither the home nor the code path belongs in `settings.local.json`'s
`permissions.additionalDirectories`, or Codex can't write there.

Then generate the user-level note, and carry its path and every block it holds into Step 6 as a `manual:` note. The
home needs none of it but the telemetry export switches (`otel`) and the agent's status line, which Codex ignores in a
project config; the rest is for Codex sessions outside one:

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

**agent command (always, except on Windows)** — `agent` is a function in the operator's own shell profile, one for
every home on the computer, so a release that changes it reaches nobody until the profile does. See what it holds;
this writes nothing:

```bash
bun "$PLUGIN_ROOT/skills/configure-skills/scripts/agent-command.ts" --home="$HOME_DIR" --check
```

- `older` → carry its `command` into Step 6, as printed. It swaps the function, leaves the rest of the profile as it
  is, and keeps a copy of the file in this home's `.state/updates/`. Never write a command of your own for this, and
  never leave a copy in the operator's home folder.
- `current` or `none` → say nothing, and leave out any `manual:` note about the `agent` command.

On Windows the release's `manual:` note stands: the operator pastes `agent.ps1` by hand.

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
