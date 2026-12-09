# Rules pass

The agent's instructions and the feedback loop: prune the prompt surface and memory, turn corrections into rules, and promote generic ones upstream. A change to the loop's own mechanics is checked first against the options already rejected in [design](../design.md).

## Step 0 — Resolve paths and install mode

```bash
HOME_DIR="${AGENT_HOME:-$PWD}"
[ -f "$HOME_DIR/.state/version.json" ] || [ -f "$HOME_DIR/.state/knowledge.json" ] || echo "NOT_AN_AGENT_HOME: $HOME_DIR"
PLUGIN_ROOT="<plugin root>"
bun "$PLUGIN_ROOT/skills/self-review/scripts/plugin-source.ts" --home "$HOME_DIR"
bun "$PLUGIN_ROOT/skills/self-review/scripts/template-drift.ts" --home "$HOME_DIR" --plugin "<source, or $PLUGIN_ROOT in consumer mode>"
```

`NOT_AN_AGENT_HOME` → stop and ask the operator to relaunch from the agent home.

`plugin-source.ts` prints `{ plugin, mode, loaded, source, repo, hosts, candidates, repository }`. It counts a checkout only when a host enables the plugin from it (Claude: this home's `settings.local.json`, then its `settings.json`, then the user's, then an install record for this home or the user; Codex: the `[plugins]` table), never a host cache even one that kept git metadata (`loaded.cache` says whether the running copy is one). Host directories follow `CLAUDE_CONFIG_DIR` / `CODEX_HOME`. Managed (policy) settings are not read. Exit 2 means it could not check (no `git`, or git refused the directory): stop and say so rather than assuming a mode:

- **`contributor`**: every enabled registration, and the loaded copy itself, resolve to one git checkout at `source` (inside the repository at `repo`). Plugin-level fixes can be edited there.
- **`consumer`**: no enabled registration is a git checkout; the loaded copy is a host cache the next update overwrites. Never edit it. Plugin-level fixes become a local override plus an upstream proposal for `repository` (Step 4, Track D).
- **`ambiguous`**: the hosts are enabled from different checkouts (`candidates` names them). Ask the operator which one is upstream before any Track D edit.

`template-drift.ts` prints, for SOUL, IDENTITY, AGENTS, the Claude bridge, and each rule file the templates ship, the `##` sections and lines this home has that the templates lack (placeholders such as `{{AGENT_NAME}}` match whatever the home resolved them to), plus rule-shaped bullets living in `USER.md` and `knowledge/user/preferences.md`. In contributor mode point `--plugin` at the checkout, so drift is measured against the templates about to ship. Its output feeds Track E every cycle.

## Step 1 — Cast a wide signal net

Read every surface where corrections and decay actually show up.

1. `<HOME>/knowledge/memory/index.md`, the whole file. `## Learnings` is the feedback synth. The brain pass owns the other sections' data (stale threads, Pending, Key Context); read them here for context and for rules that live in the wrong place.
2. The feedback log, through its digest: `bun "$PLUGIN_ROOT/skills/self-review/scripts/feedback-digest.ts" --home "$HOME_DIR"` prints the entries since the watermark's `lastProcessed` (date, label, session, first line), counts by month and label, and every `graduated:` / `graduated-rule:` marker with the later entries that share its rule's words (`later`, leads for a rule that broke after graduating). Then read the full text of the fresh entries and of each lead in `<HOME>/knowledge/raw/user/feedback.md`: the synth flattens nuance you'll need (escalation language, repeated phrasing). `--full` digests every entry; run it, and read the whole log, when the watermark may have closed rules that were never promoted.
3. `<HOME>/knowledge/raw/sessions/`, the last 7 days (or since the watermark, whichever is longer). Grep for correction phrases: `no `, `don't`, `stop`, `wrong`, `actually`, `you didn't`, `that's not`, `i told you`, `again`, `still`, `please`, `before you`, `approval`. Also confirmation phrases: `yes exactly`, `perfect`, `that's right`, `keep doing`, `exactly what`. Successes validate non-obvious choices. The compile now records corrections from the sessions as keyed entries, so the digest already holds most of them; this grep is for the turns since the last compile and for successes. For every `retired` watermark entry, and every marker whose digest `later` is empty, also grep the window for the rule's own key words: a politely worded correction can slip past a phrase list, and a rule breaking again is exactly the recurrence the markers cannot see on their own.
4. Task threads updated in the last 7 days: `[!quote]` blocks with the same phrases.
5. The prompt surface, read in full: `<HOME>/AGENTS.md` (the manual), `<HOME>/.claude/CLAUDE.md` (the Claude bridge), `<HOME>/SOUL.md`, `<HOME>/USER.md`, `<HOME>/.claude/rules/*.md`, and `<HOME>/.claude/skills/*/SKILL.md` if the home has custom skills, and `IDENTITY.md` (its `## Operational Pattern` is proposable; the preamble and `## Who` are not).
6. `<HOME>/knowledge/concepts/` and `<HOME>/knowledge/user/`: list every article, and read `knowledge/user/preferences.md` in full: a working rule filed there is a rule the manual is missing, not a taste. A theme that maps to a concept means the *thinking* landed but maybe not the *behavior* (enforcement gap, not knowledge gap). An article contradicted by current state is the brain pass's question, not this pass's.
7. Git history. Plugin side: `git -C <source> log --format='%h %ai %s' -50 -- skills templates src` in contributor mode, or the `CHANGELOG.md` beside `$PLUGIN_ROOT` in consumer mode. Commits and releases after a cycle's date are addressed work, so you can compute "violations after fix". Home side: try `git -C "$HOME_DIR" log --oneline -30`; homes with a separated git dir outside the sandbox refuse it, and then the prior cycle reports (item 9) are the home-side history.
8. `<HOME>/reports/plans/`: self-review-authored plans only (frontmatter `skill: self-review`). The folder also holds raw plan-mode saves with no frontmatter; ignore those.
9. Prior cycle reports: `<HOME>/reports/briefings/*self-review*.md`. These are the cycle count: a theme named in two prior reports is in its third cycle.
10. `$PLUGIN_ROOT/skills/`: what's installed, so Track C never proposes something already covered.
11. `<HOME>/.state/review.json`, the watermark. Feedback and session entries dated on or before `lastProcessed` are already triaged; re-open one only if it recurred after that date. Rules in `confirmedWorking` are validated; don't re-propose them unless violated since. Entries in `retired` were removed on trial; any violation after their date means restore them (Step 2). Absent file = first run: process everything. `--full` ignores `lastProcessed` for the feedback log and re-triages every entry: run it when the watermark may have closed rules that were never promoted.
12. Begin's `rule-compliance.ts` output: `regressions` and `rules` (a counted rule with violations since it graduated is present-but-violated, whatever the feedback log says), and `retryLoops`. A loop is a failure no one said out loud. Read the session it names before using it; a loop on the same tool or program in two sessions is a theme: usually a missing capability or a host gap (Track B), sometimes a rule that sends the agent the wrong way.

## Step 2 — Prune pass

The pass is about the quality of what a session carries: every loaded line true, current, said once, and worth acting on. Size is the last lens, not the first. Build a **deletion manifest** before any additive proposal. Every candidate needs evidence you verified this session (a `grep` hit, an `ls` miss, a quoted line, a commit), not a hunch. The Begin step's `brain-audit.ts` lists three kinds across every loaded file under `quality`; verify each row before it becomes an item. Classes:

| Class | What it looks like | Action |
|---|---|---|
| **Graduated** | A `## Learnings` theme whose rule already lives on a surface with the **same reach**: loaded in every session on every host the operator uses (`AGENTS.md`, `SOUL.md`, `USER.md`) or enforced by a hook or validator that runs everywhere. A skill body, a path-scoped rule, or a `.claude/rules/` file (Claude-only) is narrower than Learnings, so a theme covered only there is **not** graduated; move the rule to the manual first, then graduate. | Append a `graduated:` marker (below). Never hand-edit Learnings; compile regenerates it from the feedback log. |
| **Superseded** | A rule, fact, or decision contradicted by a later decision, the current code, or the current config. Check the machine, not the docs. | Delete, or rewrite to the current truth. |
| **Dead reference** | Names a file, tool, skill, flag, env var, path, or version that no longer exists. Verify with `ls` / `grep`. | Delete, or fix the reference. |
| **Enforced elsewhere** | Prose for a rule a hook, validator, test, or harness setting now holds. | Shrink to one line pointing at the guard, or delete. |
| **Model default** | A line on a prompt surface (`AGENTS.md`, `SOUL.md`, a rule file, a template) stating generic practice the current model already follows unprompted ("read before editing", "write clean code"), with zero violations since the watermark and no matching `## Learnings` theme. A Learnings theme is an operator correction by definition, so it never qualifies. Models improve; instructions written for an older one go stale. | **Retire on trial:** remove it and log it in the watermark's `retired` list with the surface it came from. Later cycles restore it if it's violated after that. |
| **Local override shipped upstream** | A home-local rule or custom skill added as a consumer workaround whose fix is now in the installed plugin. | Delete the override. |
| **Stuck plan** | A self-review plan over 14 days old with no follow-through. | Re-surface, downgrade, or close (set `status`, add a closing line). |
| **Closed but live** | A line that speaks of finished work as open (`quality.closedRefs`, and the memory index's `signal: closed` lines). | Rewrite to the outcome in a few words, or delete. |
| **Duplicate** | The same fact in two loaded files (`quality.duplicates`, a lead: a pointer to an article is not its copy). | Keep it where it is owned (the task, the article, the manual), cut the copy to a pointer or delete it. |
| **Heartbeat noise** | A memory line that reports what a heartbeat look or brain refresh found (`quality.heartbeatNoise`, in the memory index; the 1.1.0 upgrade cleared the daily memory files). Those runs are no longer captured; these lines are what got in before. A line about building or changing the heartbeat itself is not noise. | Delete. It is a verified item once you have read it. |
| **Narrative** | A rule buried in its incidents (`quality.narrative`: dates, task ids, "recurred"). The incidents already live in the feedback log. | Rewrite to the rule in one line. In Learnings, which compile owns, this is the over-250-character backlog below. |

**Order the manifest by harm:** what is wrong (superseded, dead reference, closed but live), then what is said twice, then narrative, then low value (model default, enforced elsewhere), then size. The budget only decides how far down the list a sitting goes: a home over its `budget` keeps going past the quality items until it fits or the operator stops it.

Run `knowledge_lint` without `fix` during the scan (it writes only its own report: dead wikilinks, orphans, invalid frontmatter) and fold its findings into the manifest as items to approve. Never call `knowledge_lint({ fix: true })` or `memory_prune` from this skill: both rewrite or delete across the whole home with no per-item approval and would touch protected sections; `sync` runs them on its own cadence.

**Restore first.** Before proposing new retirements, check every entry in the watermark's `retired` list. A correction dated after its `date` that matches the rule means the trial failed: put the text back at `from` (always a prompt surface, never Learnings), drop the entry, and say so in the report. Otherwise increment its `checks`; at `checks: 2` the retirement is permanent and the entry is dropped. This bookkeeping happens every run, including one that changes nothing else.

**A "model default" retirement is a trial with a gate, and every rules pass proposes one.** Up to three lines a sitting, or the report says why none qualified. Begin's `rule-compliance.ts` numbers are its baseline, and they go in the cycle report. Retire only a handful of lines a cycle, so a change in the numbers can be traced to them. At the next cycle the retirement stays only if no week since is listed under `regressions` and, once the compile has recorded keyed corrections, `correctionsPer1000` has not risen; otherwise restore it as above. For a rule whose effect shows in an answer rather than a command, `replay.ts` beside it sets up a blind comparison: one prompt (taken from the session a keyed correction names) asked several times against the manual at two git refs, for the operator to run and score before opening the key.

**Never prune on the "model default" ground** a safety, privacy, confidentiality, faith, or money rule, or anything that encodes this operator's own preference: the model cannot know a preference by default, and insurance rules are cheap. Those leave only on "superseded" or "dead reference", with an explicit go.

**Markers.** Graduating a Learnings theme is an append to the feedback log through the `capture` MCP tool, never an edit of past entries:

```
capture({ kind: 'feedback', label: 'graduated: <theme name as it reads in Learnings>',
          text: 'Rule: <the rule, quoted verbatim from its new home>. Now lives in <path>#<section>. <one line on why the Learnings copy can go>.' })
```

When only one rule inside a broader theme moved (the rest of the theme still earns its place), label it `graduated-rule: <theme name as it reads in Learnings>` with the same `text`: the next compile drops only that rule's wording and keeps the rest of the theme.

**The home must already hold the rule when the marker is written.** Put it on the home's own surface (`<HOME>/AGENTS.md`, `SOUL.md`, `USER.md`) in this run. A Track D edit to `templates/` does not count on its own: it reaches an existing home only after a release and an upgrade, and until then the next compile would drop the Learnings copy with nothing loaded in its place.

**A rule a tool call shows gets counted when it graduates.** When following or breaking the rule leaves a trace in a tool call (a command shape, a flag, a path written to), add a `counted` entry to the watermark (Step 6) in the same run: `{ slug, tool, when, match, since }`. `tool` is the tool's name (default `Bash`), `match` a regex over the command (or the call's input as JSON for another tool), `since` the graduation date. With `when`, the calls matching `when` must also match `match` (a commit must use `-F`); without it, `match` is forbidden (a write under the host's memory folder). Test both patterns against one real call that follows the rule and one that breaks it before writing the entry. From then on Begin counts the rule every sitting, so it is checked before a correction says it broke.

The next compile drops the theme (or the one rule) from Learnings and brings it back only if a later correction shows it broke. Quoting the rule is what lets the compiler match a later correction to it; a later correction that names neither the rule nor the action stays undecidable, which is why Step 1 also greps sessions for each graduated rule's own words. Retirements need no marker: they touch prompt surfaces only, and the watermark carries them.

**A Learnings bullet over 250 characters is a backlog.** The compile keeps such a bullet word for word and waits for this pass. Split it into its rules and decide each one: move it to the surface that should hold it (the manual, SOUL, USER, or a Track B plan when only a hook will hold it), or let it go because something already holds it, with a `graduated-rule:` marker either way. When every rule in the bullet has been decided, write the `graduated:` marker and the next compile drops the bullet.

Present the manifest grouped by class, with bytes saved per item. For each item: the exact text or path, the evidence, the action. **Verified items take one yes.** An item the machine settled (heartbeat noise you have read, a dead reference, a line naming only closed tasks, a duplicate once you have read both copies and named the one that owns the fact, prose a hook or test now enforces, a fact superseded by its named source) goes in one list: numbered, each with its text, its evidence and its action. Ask once: **Apply all** · **One by one** · **Leave them**; a typed answer such as "all but 3 and 7" applies the rest. Judgment items (a model-default retirement, a narrative rewrite, a graduation, a stuck plan) are asked on their own, grouped by class. Ask with `AskUserQuestion` under Claude Code, a numbered list under Codex, then apply. A `quality` lead the operator keeps as it is gets an `asked` entry in the watermark, with the row's `key` and `hash` and `answer: "keep"` (the brain pass's Step 4 shape), so neither the audit nor sync's offer counts it again while its text is unchanged. Quote every deleted line verbatim in the cycle report so a restore never depends on git.

## Step 3 — Cluster, count, classify the feedback

For each candidate theme:

- **Instances**: every distinct correction, as `date · source · brief quote`. Quote the raw entry, not the synth. One incident counts once: the same correction found in the feedback log, a session and a task thread is one instance (match on the session id a keyed entry carries, else the day and the quote), and instances are counted in distinct sessions, so one bad afternoon is one signal, not three.
- **Escalation language**: "never", "stop", "across the board", "again", "still". Mark severity.
- **Cycle count**: prior cycle reports that named it (Step 1.9). Cycle 3+ means earlier fixes didn't stick.
- **Coverage audit**: grep the prompt surface (Step 1.5), `$PLUGIN_ROOT/skills/*/SKILL.md`, `<HOME>/knowledge/concepts/*.md`, and the plugin's TS source for runtime guards. Classify: **missing** / **buried** / **present-but-violated** / **present-and-working**.
- **Violations after fix**: count violations after the fix's commit or cycle date. Zero = working (add to `confirmedWorking`). One or more = it didn't stick.
- **What the verdict rests on**: *written* (the rule is on a surface; that proves it is installed, not obeyed), *quiet* (no correction since the fix), *counted* (a `counted` rule at zero violations over enough calls) or *replayed* (`replay.ts`). The report names it beside every present-and-working verdict; a *written* or *quiet* one on a rule a tool call shows gets a `counted` entry proposed.

Rank by `severity × instances × cycles`. Drop anything with fewer than two independent signals (two sessions), or that's present and working, with one exception: a single entry the operator phrased as a standing rule ("remember", "from now on", "always", "never", "going forward") is eligible on its own. "Present and working" is judged on this home only; whether the plugin has the rule is Track E's question, not a reason to drop it here. If nothing clears the bar, say so and skip to Step 5 with just the prune results.

## Step 4 — Propose 1–5 changes

| Coverage state | Proposal |
|---|---|
| Missing | **Add** (Track A). Pick the surface by scope: identity → `SOUL.md`, procedure → `AGENTS.md`, Claude-only behavior → `.claude/CLAUDE.md`, path-scoped → a `.claude/rules/` file, skill-specific → the skill. |
| Buried | **Move** it to a higher-salience surface (Track A) and delete the old copy in the same change. Never duplicate. |
| Present-but-violated | **Escalate** to enforcement (Track B plan): prose already failed, so the plan must name a verification artifact (a hook, validator, or test that fails when the rule breaks). No artifact, no escalation. Or move it to SOUL's `## Core Truths` if it's identity-level. |
| Generic, useful to every user of the plugin | **Promote upstream** (Track D), after a framing audit. |
| Present in this home, missing from the templates (from `template-drift.ts`) | **Promote upstream** (Track E), after the same framing audit. |
| A recurring multi-step procedure (3+ instances) | **Skill** (Track C). |
| A retry loop on one tool or program in two or more sessions (Step 1.12) | **Tool gap**: a Track B plan for the missing capability, or a host capability row when the host can't do it. A rule only when the loop came from the agent ignoring one. |

**Track A: home prompt edits.** For each: the target path, the current text (read it, quote it), the proposed text, the coverage state, and one sentence on why this surface.

**A sitting does not leave the brain heavier.** Every addition names in the same proposal what leaves, with the bytes of each, so the sitting nets out at or below where it began (`context-weight.ts` at Begin and Finish). Growth the operator approves anyway is named in the report with its reason. A Track D or E addition is held the same way against its template's cap in `src/contracts/templates.test.ts`.

**Track B: code-change plans.** Never edit code in this skill. If a self-review plan for the theme exists in `<HOME>/reports/plans/`, update it with `Edit`. Otherwise create one with the `report_write` MCP tool:

```
report_write({ category: 'plans', slug: 'self-review-<theme>', title: 'Self-review: <theme>',
               skill: 'self-review', status: 'draft', body: <plan markdown, no frontmatter> })
```

Plan sections: **Motivation** (signals with specifics), **Coverage gap**, **Files touched**, **Proposed change** (code sketch), **Trade-offs**, **Implementation steps**. A plan for plugin code names the plugin paths and says which mode it was written in.

**Track C: skill install or create.** Only for a recurring multi-step procedure. Name the source, install path, and the pattern it addresses.

**Track D: promote upstream.** A Track A change only fixes this home. When the fix is **universal** (helps any operator, not a fact about this one), **durable** (a settled preference, not an experiment), and passes the **framing audit**, it should also reach the plugin: `templates/` (what new homes get), a skill body, a compile prompt under `src/knowledge/`, or code (as a Track B plan). The prune pass applies upstream too: an obsolete line in a shipped skill or template is a Track D deletion.

Framing audit, mandatory before any text goes upstream:

- No personal references, real client or repo names, private accounts, or private paths. Genericize to `acme`.
- No literal agent name in `templates/`: they carry `{{AGENT_NAME}}`, which each home resolves to its own agent's name. Hardcoding one reintroduces a name `upgrade` can't reconcile.
- Re-frame personal-agent assumptions (personal accounts, personal cost) for a fresh install.

Then, by install mode:

- **contributor**: propose the diff against the checkout at `source` (under `ambiguous`, the one the operator picked); after a go on that specific diff, `Edit` it there. The edit stays uncommitted in the working tree; commits and `/release` stay with the maintainer. Run the checkout's tests for anything under `src/` or `skills/*/scripts/`. If the home also carries the Track A copy, say whether it can be deleted once the release lands (next cycle's "local override shipped upstream" check will catch it either way).
- **consumer**: do two things. First, the local fix, so it works today: a home-level override applied as Track A, on a surface every host the operator uses loads (an `AGENTS.md` section; a `.claude/rules/` file only for Claude-only behaviour, since Codex never reads it; a custom skill under `.claude/skills/` for a procedure). Second, an upstream proposal written with `report_write({ category: 'plans', slug: 'self-review-upstream-<theme>', skill: 'self-review', status: 'draft', ... })` whose body is a paste-ready issue for `repository`: the problem, the evidence (framing-audited), and the proposed diff. `<theme>` is kebab-case and at most 39 characters (the slug limit is 60); the full theme name goes in the title. Filing it is outbound: hand the operator the file path and the repo's new-issue URL, and file it yourself only on an explicit go.

For each Track D proposal: the source rule, the target path (checkout path or upstream path), the generic text, and a one-line audit note on what was scrubbed (or "nothing personal to scrub").

**Track E: upstream drift. Runs every cycle, outside the 1–5 cap and the Step 3 filter.** A rule already in this home looks present and working, so the theme pipeline never promotes it; this track exists for exactly that. Walk the `template-drift.ts` output and sort every home-only line into:

- **Generic**: a rule any operator's home should carry. Propose it upstream with the Track D mechanics (framing audit, then by install mode) into the template section it belongs in; a code-only rule goes to the engineer skill instead of the always-loaded manual.
- **Personal**: this operator's faith, family, business, sibling agents, accounts, or tastes. Record it in the watermark's `personal` list so later cycles skip it.
- **Pending upgrade**: the template already has a newer version and the home simply hasn't upgraded. Say so and move on.
- **Rule-shaped bullets** in `USER.md` or `preferences.md` are a working rule filed in the wrong place: move it to the manual or SOUL (Track A), then decide generic or personal as above.

A graduation (Step 2) in contributor mode checks the same thing: when the rule it graduates into the home is generic, the template edit is proposed in the same run, so a rule never ends up graduated in one home and missing from every other.

## Step 5 — Discuss, then apply

Walk through the proposals one at a time (Track E promotions can be approved as a batch per target file). The operator's call on each: **Apply** (Track A, now) · **Plan** (Track B) · **Install/Create** (Track C) · **Promote** (Track D or E, only after a go on that specific diff) · **Skip** · **Revise** (take the redirect, re-propose) · **Watch** (park it). Confirm each edit landed before moving on.

## Step 6 — Wrap up

Summarise for the sitting's report (SKILL.md, Finish):

- Pruned: N items (by class), graduation markers appended, retirements restored or made permanent
- Track A edits, Track B plans (paths), Track C skills, Track D promotions (edited in the checkout, or upstream proposals written), Track E drift (promoted, marked personal, pending upgrade)
- Skipped, watched, stuck plans surfaced

The summary names every edit, plan path, and watched theme, and hands every deleted line to Finish for `## Removed`.

Then hand Finish this watermark update for `<HOME>/.state/review.json`. Finish writes it after the report, so each new `retired` entry's `report` is the relPath the report write returned. It merges with the prior file (the brain pass's keys stay as they are):

```json
{
  "lastProcessed": "<today, YYYY-MM-DD>",
  "lastRun": "<today>",
  "confirmedWorking": ["<rule slug>"],
  "watching": ["<theme slug>"],
  "personal": ["<file>#<section>: <first words of the line>"],
  "retired": [{ "slug": "<rule slug>", "date": "<today>", "from": "<path>#<section>", "checks": 0, "report": "<relPath of the cycle report holding the removed text>" }],
  "counted": [{ "slug": "<rule slug>", "tool": "Bash", "when": "<regex, optional>", "match": "<regex>", "since": "<graduation date>" }]
}
```

`counted` entries stay while their rule is on a prompt surface; drop one with its rule, and fix one whose `rules` row reports an `error`.

`confirmedWorking` takes rules validated by a success signal or zero violations after their fix; carry prior entries forward and drop one only when it's been violated since. A slug lives in at most one list: retiring a rule removes it from `confirmedWorking` and `watching`; restoring it puts it back in neither. `retired` holds each trial retirement, with `checks` counting the later runs that looked for a recurrence and found none, until Step 2 restores it or makes it permanent. Sync reads `lastRun` for its cadence nudge, and `checks` only advances here, so this write happens every run, even one with no report.
