# Baseline (Step 5)

## Step 5 — Stamp the new baseline

Rewrite `$DATA_DIR/version.json`: set `templateVersion` to `$INSTALLED`,
preserve `initializedAt` (on the onboard path there's none — set it to today),
set `lastUpgrade` to now (ISO-8601 with tz offset), and append a history entry
`{ "from": "<baseline-or-null>", "to": "<installed>", "at": "<now>" }`.

```bash
date +%Y-%m-%dT%H:%M:%S%z   # use for lastUpgrade / history.at
```

(Write the JSON with the Write tool, keeping every key this step doesn't set: `plugin`,
`initializedAt`, prior `history` entries, and a moved home's `migratedFrom`, which its
welcome reads until the move is finished.)

Then snapshot the templates this home now tracks, so the next upgrade has its base:

```bash
DATA_DIR="$HOME_DIR/.state"
mkdir -p "$DATA_DIR/template-base"
if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete "$PLUGIN_ROOT/templates/" "$DATA_DIR/template-base/"
else
  cp -R "$PLUGIN_ROOT/templates/." "$DATA_DIR/template-base/"   # TODO(windows): Git Bash has no rsync, so a template removed upstream stays in the base
fi
```

The snapshot is mirrored, never deleted and recopied: a `rm -rf` on a built path is refused under
auto mode in a home that keeps `rm -rf` in `permissions.ask`, which init does.

**Reconcile the init baseline outside the templates (built-in invariant, every run).** Init
writes a home's `.gitignore`, its `permissions.allow` / `permissions.ask` / `permissions.deny`
entries, its sandbox, its `plansDirectory`, its `idleCompaction`, its `enableArtifact` and its Haiku-tier model once, and no template merge
touches them, so a home
that missed one stays behind forever. The `.gitignore` gap loses data: without `!.state/knowledge.json` the compile
cursor never enters history, and a restored home's next compile re-ingests everything. Reconcile
unconditionally, never via a CHANGELOG block, so a home that skipped releases still converges:

```bash
bun "$PLUGIN_ROOT/skills/init/scripts/home-baseline.ts" --home "$HOME_DIR" --write
```

- **`gitignore`** is already written, the same reconcile init Step 7 runs.
- **`identity`** is already written: `stamped` means `version.json` now records this plugin
  (`plugin`), which is how the runtime tells this agent's data dir from a sibling's. `current` and
  `no-baseline` need nothing. `mismatch` means the baseline records another plugin, so this is not
  this agent's home: stop and tell the operator which plugin it names. `unreadable` means
  `version.json` didn't parse; restore it from the brain repo.
- **`settings.allowMissing`** / **`settings.askMissing`** are the init Step 7 entries the home
  lacks (Step 7 is the source of truth; never restate the lists here). An entry the operator put
  in `ask` or `deny` is their decision and is never granted; `remove_worktree` is never listed.
  The `ask` entries are the only gate that survives auto mode's classifier, so a home missing
  them has no enforced checkpoint before a push or an outbound request.
- **`settings.denyMissing`** is what to add to `permissions.deny`: the Python and secrets guards
  always, and init's core deny list while the user settings carry no deny list of their own. An entry the
  operator already placed in any list is theirs and is skipped, so moving one to `ask` or `allow`
  is how they opt out.
- **`settings.sandboxBlock`** is init's sandbox block, reported when neither the user settings
  enable the sandbox nor the project sets `sandbox.enabled` either way; `null` otherwise and on
  native Windows. Deep-merge it into the project `sandbox` (existing values win, lists union), so
  a home whose sandbox came from user settings that later turned it off gets it back.
- **`settings.sandboxMissing`** holds `allowWrite` and `allowedDomains` entries to add under
  `sandbox.filesystem` and `sandbox.network`, so `uv run` can reach its cache and PyPI, and
  `denyRead` entries to add under `sandbox.filesystem`, so Bash can't read the secrets store.
- **`settings.retiredGrants`** lists a retired skill's or tool's grant still in a list (an older release's
  `settings:` action can re-add one after a newer script mapped it): replace each `entry` with its
  `replacement` entries in the same `list` (a prefix rule keeps itself and gains the successors it
  no longer reaches), and drop a successor from `allow` when it also sits in `ask` or `deny`. The retired names live in `RETIRED_SKILLS` and `RETIRED_TOOLS` in `src/shared/retired-skills.ts`.
- **`settings.plansDirectory`** is the value to set, `null` when the home already has one or when the reports root sits outside the home (Claude Code ignores a plans folder outside the project).
- **`settings.idleCompaction`** is the value to set (`false`), `null` when either home file already
  sets the key, whatever its value.
- **`settings.enableArtifact`** is the value to set (`false`), so the Artifact tool stops publishing
  the home's pages and plans to claude.ai; `null` when either home file already sets the key,
  whatever its value.
- **`settings.haikuModel`** is the value to set in `env.ANTHROPIC_DEFAULT_HAIKU_MODEL`, when the
  home has none or one an earlier release wrote; `null` when it is current or the operator's own.
- **`settings.privacyEnvMissing`** lists init's privacy opt-outs that neither home file sets: add
  each to `env` in `settings.json` as `"1"`. A key already present keeps its value, whatever it is.
- **`settings.trafficKill`** finds `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, an earlier release's
  default that also hides `/design`, artifacts and Remote Control. `home` lists the home files that
  still set it: delete the key from each (it is the plugin's, like a retired grant, and `"0"`
  doesn't undo it). `user: true` means `~/.claude/settings.json` sets it for every home on the
  machine: never write that file; carry a `manual:` note telling the operator to delete the line.

The script reads both home settings files as the one view Claude Code acts on, so an entry kept in
`settings.local.json` is never reported missing. Read `$HOME_DIR/.claude/settings.json` once, union
every list above and set `plansDirectory`, `idleCompaction`, `enableArtifact`, the Haiku-tier model and the privacy opt-outs in one
in-memory merge, and write it with the Write tool, same as Step 7 does; no `jq`. The traffic-kill
deletion is the one edit that can reach `settings.local.json`, the same way. Never remove or
reorder an operator's entry; a retired grant is the plugin's, not theirs.

If a write fails with a permission error, the operator's sandbox protects the settings files from
agent writes (a correct posture, and the default in some setups; both `settings.json` and
`settings.local.json` sit in the protected `.claude` folder). Don't retry or work around it —
surface the exact JSON block for each file for them to paste and carry it into the Step 6 report
as a `manual:` note.

**Re-point the status line (built-in invariant, every run).** The home's `statusLine` runs
`src/cli.ts statusline` from the plugin checkout, and a
version-pinned plugin cache moves on every release, so a stale path leaves the footer blank with
nothing on screen saying why (the SessionStart context flags it until fixed). Generate the current
entry, never type it:

```bash
bun "$PLUGIN_ROOT/src/cli.ts" statusline --setting
```

Claude Code uses the `statusLine` in `settings.local.json` when it has one, else the one in
`settings.json`. If that one's command runs `src/cli.ts statusline` and the object differs from the
printed one (another path, or a key the printed one sets differently or adds), replace the object with
the printed one in the file that holds it; if neither file has a `statusLine`, add it to
`settings.local.json`, since the command names this machine's checkout; anything else is the
operator's own line and is kept. Same write discipline as the `ask` backfill above (in-memory merge, the
Write tool, no `jq`, and the permission-error fallback to a `manual:` note). A changed entry shows
on relaunch; say so in the Step 6 report. The agent rows under the prompt need nothing here: the
plugin's mods draw them.

**Check the user-global auto-mode block (built-in invariant, every run).** The recommended
block lives in init's settings playbook (`references/playbooks/settings.md`), and it moves with the plugin. A copy the
operator pasted earlier goes stale silently, and from then on every write to the file the new
rule names is judged as Instruction Poisoning.
Never transcribe the block or compare its prose by eye — generate and check it:

```bash
DATA_DIR="$HOME_DIR/.state"
bun "$PLUGIN_ROOT/skills/init/scripts/automode-block.ts" --home "$HOME_DIR" --check \
  --out "$DATA_DIR/updates/automode-block.md"
```

It prints a JSON report and writes a readable note to `.state/updates/automode-block.md`
(status, the sentences that changed per rule, the full replacement strings, the full block),
so the operator can open it after the session instead of scrolling back. In the JSON: `status` is `absent`
(never adopted), `stale` (one or more rules differ from the current text), or `current`;
`rules` lists every canonical rule with `current` / `stale` / `missing`; `replacements`
carries the exact text of each rule that needs replacing; `block` is the whole recommended
block with this home's path substituted. `environment` is never compared or proposed —
operators extend it per home. `homeListed` says whether its `Agent homes:` entry names this home;
when it's `false` the status is `stale`, and the note tells the operator to add this home's path to
that entry, keeping the homes already there (a moved home is the usual case).

- `current` — silent.
- `stale` — a `manual:` note in the Step 6 report: for each `replacements` entry, its list and
  name, its `changes` (the OLD/NEW sentences, so the operator sees what actually moved), and
  the full `text` **verbatim** inside a json fence, plus the note path and the one
  consequence of ignoring it: under auto mode, template merges and seed imports append to
  `AGENTS.md` will be classified and may prompt or block until the block is refreshed.
- `absent` and `defaultMode` unset — this operator is likely riding Claude Code's fragile
  built-in default (it needs Pro/Max/Team OAuth and reachable feature flags, and it skips
  the first session after every update), and is the profile that reports
  permission-prompt fatigue. Print `block` in full as a `manual:` note with its one-line
  tradeoff (Instruction Poisoning is a genuine defense and the knowledge-tree exception
  lowers it, bounded by the carve-outs the block spells out) and the file path.
- `absent` and `defaultMode` set (any value — an explicit Manual is a choice) — stay
  silent: the operator has decided.

Same discipline as init in every case: **print only, never write user-global settings,
never gate the upgrade on it.** That file governs every project on the machine and the
block is the classifier's own rule set; an agent rewriting it from inside a session is
the edit the classifier exists to catch.

Next: Steps 6–7 in [report](report.md).
