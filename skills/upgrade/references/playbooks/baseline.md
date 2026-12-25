# Baseline (Step 5)

## Step 5 — Stamp the new baseline

Rewrite `$DATA_DIR/version.json`: set `templateVersion` to `$INSTALLED`,
preserve `initializedAt` (on the onboard path there's none — set it to today),
set `lastUpgrade` to now (ISO-8601 with tz offset), and append a history entry
`{ "from": "<baseline-or-null>", "to": "<installed>", "at": "<now>" }`.

```bash
date +%Y-%m-%dT%H:%M:%S%z   # use for lastUpgrade / history.at
```

(Write the JSON with the Write tool, keeping every key this step doesn't set: `plugin`, without
which the runtime stops treating the folder as this agent's home and every tool refuses,
`initializedAt`, prior `history` entries, and a moved home's `migratedFrom`, which its
welcome reads until the move is finished.)

Then check the record. This puts back a dropped `plugin`, and otherwise writes nothing, since Step 4 closed
every other gap:

```bash
bun "$PLUGIN_ROOT/skills/init/scripts/home-baseline.ts" --home "$HOME_DIR" --write
```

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

**`switchesToPaste`, whatever the status:** two settings Claude Code reads only from the operator's own file, which
they haven't set. When it isn't null, quote it word for word as a `manual:` note, unless you print the whole `block`
below, which holds them.

- `current` — nothing more to say.
- `unreadable`: the operator's settings file doesn't parse, so whether they have the block can't be told. Never
  print `block`; a line of the baseline's `manual` already asks them to fix the file.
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
- `absent` and `defaultMode` set (any value — an explicit Manual is a choice) — leave the
  block out: the operator has decided.

Same discipline as init in every case: **print only, never write user-global settings,
never gate the upgrade on it.** That file governs every project on the machine and the
block is the classifier's own rule set; an agent rewriting it from inside a session is
the edit the classifier exists to catch.

Next: Steps 6–7 in [report](report.md).
