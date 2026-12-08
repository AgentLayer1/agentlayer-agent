# `brief`

1. **Understand the work per target.** For `pr` and `range`: `git -C <repo> log --format='%h %s%n%b' <base>..<head>` for the messages, `git -C <repo> diff --stat <base>...<head>` for the shape, then the diff itself, read for what changed grouped by concern. For `working-tree`: `git -C <repo> diff <base> --stat`, the diff, and every untracked file in full. For `paths`: every file in full. Pull every assertion out of whatever states the intent into a working list: commit messages for `pr` and `range`; the task thread, the plan or spec the change implements, and the operator's own description for `working-tree`; the artifact's own assertions for `paths` (every "always", "never", "must", every path, tool name, parameter, flag, and number it names), plus for a plan the existence, completeness, scope, order, verification, and alternatives claims in `../plans.md`, with its settled decisions listed apart. Each becomes a numbered claim with what would falsify it. Add claims for anything the work does that its stated intent does not mention. On a code target, end each claim a run could falsify with `(probe)`, and fill the Probes section: the repo's test command, where its tests live, and the public interface the probes may call (exported names and signatures, routes, flags), never the implementation.
2. **Name the bug classes.** What already bit this work (a crash found in testing, a finding from a prior round or a prior PR review, an instruction a model failed to follow), described so the reviewer can hunt the remaining instances: the shape, why it compiles, passes tests, or reads fine, where the rest would hide.
3. **Write the dossier** from `../../templates/dossier.md`. On a new dossier every section is present, the round-1 Findings heading is empty (one per slot under `--reviewers`), and the Ledger is empty (or seeded from prior reports, one row per finding they raised, linking the report). The template's Stance carries a code paragraph, a prose paragraph, and a plan paragraph; keep the one that applies, or the prose and plan paragraphs together for a plan. A code target keeps the Design lens section, with the engineer skill's absolute path filled in (the sibling of this skill's directory); every other kind drops it. On `--refresh`, rewrite only the Brief and the status line.

   Before saving, check the Brief as the reviewer will meet it: every path in What to review exists and is readable from `<HOME>`, every claim names what would falsify it, and the Brief names no `<HOME>` path besides the dossier and the artifacts under review.
4. **Save.** New dossier:

   ```
   report_write({
     category: 'reviews',
     slug: 'adversarial-<short-topic>',          // 'adversarial-pr-<n>' for a PR
     title: '<Work title>: adversarial review dossier',
     skill: 'adversarial-review',
     status: 'draft',
     body: <the dossier, no frontmatter>,
     tags: ['adversarial', '<branch, pr-<n>, working-tree, or artifact basename>', '<domain>', ...],
     extra: { round: 1, kind: '<pr · range · working-tree · paths>', task: '<id or null>',
              repos: ['<absolute path>', ...],            // code kinds
              heads: ['<name> <base>..<head>', ...],       // code kinds, rewritten each round
              paths: ['<absolute path>', ...],             // paths kind; line counts and SHAs live in the brief
              plan: true,                                  // a plan only
              grounding: ['<name> <ref>@<sha>', ...] }     // a plan only, rewritten each round
   });
   ```

   Every `extra` value is a string, number, boolean, or a flat list of those: frontmatter renders as a property in Obsidian, and a nested value shows as raw JSON (the tool rejects it). Structured detail belongs in the body.

   Existing dossier: `Edit` in place. Never a second file for the same target.
5. **Hand back.** The banner, the dossier path, the claims count, and the handoff in one fenced block per reviewer slot so `/copy` lifts it:

   ```
   Read <absolute dossier path> and do what "Brief for the reviewer" says. Write your findings into that same file under the empty heading "## Round <n> — Findings (Reviewer)". Change nothing else in it and nothing in the repositories or the files under review. When you are done, reply with only the path of the file.
   ```

   One line after it: the reviewer session is launched from `<HOME>` so the file is writable, and the repositories or artifacts must be readable from it. Under `--reviewers`, each block names its own slot heading.
