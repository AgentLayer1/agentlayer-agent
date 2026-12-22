# PR review

**You own a verified verdict on a teammate's PR** and the words to deliver it: the change explained well enough to discuss with its author, every defect proven against the code, and paste-ready comments anchored to `file:line`. Start with the [PR foundation](../pr/foundation.md); this playbook adds the hunt.

Every response begins with `🔍 PR review (read-only against GitHub · local worktree build)` (`drafted on GitHub, pending` in place of `read-only against GitHub` once `github_review_draft` has put the review there, never on the flag alone), with `· re-review of <date>` on a re-review, and `· --quick`, `· --no-local`, `· --full` or `· --fresh` appended when given.

## Stance

The foundation's stance holds, plus:

- **Unchanged code is not a regression.** Before calling something broken, `git blame` it. A months-old block is almost always intentional design you do not yet understand. Findings are scoped to what this PR introduced, made worse, or newly made reachable.
- **A finding is a failure scenario, not an opinion.** Every finding names concrete inputs or state and the wrong outcome. If you cannot write that sentence, it is a question for the author, not a finding.
- **The principles are the bar, not taste.** A structural finding cites the principle or repo rule it applies, by name, so the author can read the rule rather than argue with the reviewer.
- **Judge the meal and its ingredients** ([principle](../principles/judge-the-meal-and-its-ingredients.md)). The `outcome` lane runs the change against probes written from its intent; the reading lanes hold its code to the architecture, the conventions and the principles. Both run on every review that has an intent to probe, and neither stands in for the other: passing probes never clear a structural finding, and a clean reading never clears a failing probe.

## Re-review

A prior review of the same PR (foundation Step 1) makes this run a **re-review**, unless `--fresh` is given. The author has usually pushed fixes and replied, so a second full pass mostly re-reads what hasn't changed and buries the delta.

**When `headRefOid` is the very commit the prior review read**, the code is already judged, unless that review was a `--quick` pass: after one, run the full Steps on the whole PR, with `sinceReview` filled. First run whatever the prior review couldn't: a gate or probe marked not run that can run now, or the outcome agent when it has no probe rows or the body now makes a claim it never probed, and write each result into that review's saved data and page, its summary comment included (when the script refuses because the status moved, as out of `draft`, save a new card that supersedes it). Read CI at the head. Then:

- Nothing failed or went red, none of its comments are on GitHub, and nobody has written on the PR since: under `--draft`, sending it is the whole job, as [pr catch-up](pr-catch-up.md) step 1 describes. Without it, say the review is ready, with its page and verdict, and ask the closing question.
- Otherwise carry its gates, probes, findings and `size` into the new report, each check row naming the date it ran (a carried gate counts as run, so this is no `draft`). Re-read the conversation (item 4 below), check the description, and send each finding a reply disputes or calls fixed to a verifier. With nothing to run there is no worktree: the verifier reads the head through `git -C "<repoPath>" show <head>:<path>`, `grep <symbol> <head>` and `blame <head>`. A comment already on GitHub is never drafted or pasted again; with nothing left to send, **Next** says it waits on the author.

**Any other head** takes the list below, one where only the base was merged in included: a merge can break what both sides had right, and an edit made resolving its conflicts shows in no other commit. Read that edit with `git -C "<worktree>" show --remerge-diff <merge>` (it writes to the repo's objects, so where the sandbox refuses it, `git -C "<worktree>" diff <merge>^1 <merge> -- <the files the PR changed before the merge>`, never `--cc`, which hides a conflict settled by taking one side whole). For a base merge the lanes read that edit, and the PR's own files against what the base changed that they call or that calls them, never the base's other files; the gates and the probes run as for any push.

1. Diff `<prior head>..<head>` in the worktree (`git -C "<worktree>" log --oneline` and `diff --stat` over that range). A force-push that dropped the prior head means the diff can't be trusted: say so and run `--fresh`.
2. **Re-verify every prior finding and question at the new head**, one verifier per batch, each prompt the path of a `verify.md` written as step 3 describes plus the findings it re-checks: `fixed`, `changed` (the code moved, the problem moved with it), `open`, or `moot` (the code is gone). Each becomes a `sinceReview.findings` row with the anchor that proves it; a still-open one stays a finding with `priorId` set to its old id.
3. **Run the lanes on what changed since**, the files in that range plus their blast radius, and on the whole PR only for the case against. The coverage checklist is that file set; the rest is "reviewed in the <date> review" in the Coverage check.
4. **Re-read the conversation since the prior review's date**: new threads, the author's replies, and which of the operator's comments were posted and how they were answered. A reply that claims a fix is checked at the head, like any claim.
5. **Re-run the probes.** The outcome agent writes them again from the last review's probe rows, the same claims in a clean room. A probe that failed last time and holds now backs its finding's `fixed` with the run; one that still fails keeps it `open`, whatever the author's reply says. New claims in the body or the commits since get new probes. When the last review has no probe rows (it predates the outcome lane, or skipped it), the outcome agent runs on the PR's claims exactly as on a first review, even with no commits since: a PR is never approved on a reading alone because an earlier pass never ran it. Only `--quick`, a docs-only PR, a PR that states nothing testable, or the operator's say-so skips it; "no new claims since the last review" is not a reason.
6. Re-check the description against the head (it often lags the fixes), and re-run the local gates in full: a fix can break what the first review saw pass.

The page opens with **Since last review**, and the summary leads with the delta. `--fresh` is for when the PR was rewritten, the prior review is untrustworthy, or the operator asks for it; it still reads the prior report, re-checks its findings and failed probes as items 2 and 5 say, and fills `sinceReview`, so the delta is never lost.

## Stacks

Stacked PRs are reviewed as one solution from the edge (foundation Step 0), so the operator judges the design whole and still posts each comment where it belongs:

1. **One report for the stack**, on the edge PR: `stack` lists every layer parent first, the slug is `pr-<edge>-<topic>-stack`, the title names the stack (`PR #<edge> (author): <verdict> on the <topic> stack`), and the banner adds `· stack #<base>→#<edge>`. It supersedes the edge's prior review and lists every layer's earlier reports in `prior`.
2. **Every finding names its layer** (`pr`): the layer whose commit introduced the anchored code, from `git blame` mapped onto the layer heads. Its comment is posted on that layer's PR, or as a reply on the thread that raised it, whichever layer that thread is on, so its anchor and every line number in it are taken at that layer's head (`stack[].head`), not the edge's: layers above it add lines, and the author reads the layer's own diff. Lanes return `pr` with each finding; map their edge lines to the layer head before writing the report. A defect that only appears when two layers meet goes on the upper one.
3. **Every layer's conversation**: the thread list covers all of the stack's PRs, each thread keeping its own URL, so the page labels it with its PR.
4. **The description check covers every body.** Claims are per layer (`#<layer>: …`), and `proposed` describes the edge PR's body as the stack's overview, naming what each layer adds.
5. **A re-review reads the stack's `range-diff`** against the last reviewed edge (`git range-diff <old base>..<old edge> <new base>..<new edge>`): new commits, rewritten commits and identical ones. A rebase onto a newer base is not a change. The lanes run on the new and rewritten hunks.
6. **The chat reply groups the top items by layer**, so the operator can work one PR at a time. The page's PR filter does the same on Findings and Review conversation.

## Steps

1. **Foundation Steps 0–3.** Resolve the target (a teammate's PR, or the operator's own under an explicit `/engineer review`), prior context, check out the head (a throwaway `pr-<n>-review` worktree, or the operator's own branch for a self-review) and understand the change (the **How it works** draft), then the local gates.
2. **Adversarial fan-out.** Size it from the foundation's coverage checklist and triage first:
   - **Small** when the PR changes fewer than 60 production lines (tests, generated files, docs and the files skipped up front not counted) and no file is triaged `risk`: no lane agents. The orchestrator walks every lane's checklist in [dimensions](../pr/dimensions.md) itself, one lane at a time and each by name, then answers the case against's three questions as a separate pass, and returns findings in the same shape with each lane's coverage line. The outcome agent still runs on its own, since the orchestrator has read the diff and cannot write its probes, and every blocker or fix-before-merge candidate still goes to an independent verifier (step 3).
   - **Compact** when it is not small, changes fewer than 300 lines outside the files skipped up front and no file is triaged `risk`: three agents, each carrying three lanes (`correctness`, `regressions`, `tests` · `invariants`, `security`, `performance` · `conventions`, `generated-code`, `hygiene`).
   - **Full** otherwise, or with `--full`: one agent per lane. A small PR that touches a risk surface stays full, since that is where the depth pays. The size comes from these rules alone. Cost is never a reason to pick a smaller one: a PR with a `risk` file runs full unless the operator asks for less, and then the Fan-out check row says it was their call. The Fan-out row names the size and the rule that picked it. The data records it as `size` and `sizeBy` ([PR report](../pr/report.md)), and the report script refuses a risky PR below full unless `sizeBy` is `operator`. A self-review of the operator's own PR is sized by the same rules as a teammate's: whose PR it is never makes a review smaller.

   - **Architecture** joins either size when the PR adds a provider, an integration, or a module, adds a folder of eight or more files, or changes about 1,500+ production lines across more than one app: one more agent on the `architecture` lane. Its file-layout comparison (the new folder today beside an organized target) goes in every such review, even when the rest of the section is short. It reads the whole PR, not a file list, and returns the report's `architecture` data beside any findings.

   Launch the lanes in [dimensions](../pr/dimensions.md) as parallel `Agent` calls, all in a single message. Every agent this playbook launches (each lane, the case against, the outcome agent, every verifier) uses subagent type `agentlayer:pr-reviewer`, the plugin's review agent: it starts without the home's own instructions and memory, which a review never reads, so each of its turns re-reads tens of thousands fewer tokens. Its prompt and the brief file it names are therefore its whole world: everything listed here goes in one or the other. A host's glossary maps the type to one of its own; the Fan-out check row names the type that ran. **The shared brief is written once, not into every prompt.** Fourteen prompts that each restate the same context cost that context fourteen times as output, then again on every later turn of the orchestrator. Make the review's scratch folder now, `mktemp -d "${TMPDIR:-/tmp}/pr-<n>-XXXXXX"` (the report's data file goes in it too), and write `<scratch>/brief.md` there: copy [reading](../pr/reading.md) in with `cat` rather than retyping it, then add the common rules that open [dimensions](../pr/dimensions.md), the hard rules the home's manual or an extension of this skill sets for reading code or data (restated in full), the PR number and repo, the worktree path, the head SHA and the base ref, the changed files with the one command that prints their hunks, the relevant concept articles' paths, the repo conventions path, the coverage checklist, the thread list from foundation Step 1 (every open point, with its author and link, and the rule: a point already raised is returned with `raised: <link>`, not as a new finding), the absolute paths of every addendum under `../pr/langs/` whose language appears in the changed files ([swift](../pr/langs/swift.md) for `.swift`, [typescript](../pr/langs/typescript.md) for `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`), and the return shape below. Each lane prompt is then short: the brief's absolute path, read in the agent's first batch; the checklist of each lane it carries, verbatim; and the absolute paths of the principle and playbook files the lane names (the agent reads them before judging). Each agent returns findings in this exact shape, one per finding, then one coverage line per checklist file, nothing else:

   ```
   file: <repo-relative path>
   line: <line on the head commit>
   code: <the anchored line or lines, verbatim from the head commit>
   lane: <the lane's slug from dimensions>
   severity: blocker | fix-before-merge | nit | question
   claim: <one sentence, the defect>
   failure: <concrete inputs/state → wrong outcome>
   evidence: <what you read or ran: file:line, command, output>
   principle: <the principle or repo rule applied, or none>
   fix: <the change, as a diff or one sentence>
   introduced: yes | made-worse | pre-existing
   raised: <the thread's link, when a reviewer already raised it, or none>
   pr: <in a stack, the layer whose commit introduced the line (`git blame` onto the layer heads), or none>
   ```

   ```
   coverage: <path> reviewed | skipped (<reason>)
   ```

   The `code:` lines are the anchor of record; `line:` is where they sat when the lane looked. A finding whose snippet is not in the file is unverifiable, so copy it exactly. `--quick` replaces the fan-out with a single inline pass over the `correctness`, `invariants`, `generated-code`, and `hygiene` lanes against the diff alone.

   In the same message (not under `--quick`, and on a small run answered by the orchestrator instead, as above), launch one more agent, **the case against**. Its prompt is the brief's path and the How it works draft, and answers three questions in one or two sentences each: the strongest argument against merging this as it stands; the most likely way it causes a problem three months from now; and, if 40% of the diff had to go, what goes and why (the load-bearing remainder is what the human should read hardest). Any concrete defect it names comes back in the finding shape with `lane: case-against` and is verified like the rest; the three answers go to the report as written.

   In the same message, launch **the outcome agent**, the [outcome lane](../pr/dimensions.md) in a clean room. It is the one agent that never gets the diff: its prompt carries [reading](../pr/reading.md) verbatim (its hunk rule applies only once its probes are written), the same hard rules as the brief restated in full, the PR number and repo, the head worktree path, the base worktree path when one exists ([foundation](../pr/foundation.md) Step 2), the PR body, the linked issue's or task's acceptance criteria and any walkthrough report's test plan, the list of exported symbols, routes and flags the changed files expose (names and signatures only, no bodies), the repo's test command and where its tests live, the lane's checklist verbatim, the absolute paths of its **Reads** files, and its own two rules beside reading's hard rules: probes are written before any implementation is read, and it writes only new files where the repo keeps tests and returns every path it created. A command the sandbox refuses is a probe row marked `not-run`, with its error. It returns its failures in the finding shape and one probe row per probe. It is skipped under `--quick`, for a PR that changes only docs, comments or config with no behavior behind it, and when the PR states no intent to test; each skip is one line under Not checked, and an Outcome probes check row says `not-run` with the reason. The data names it in `outcomeSkipped`; no other reason exists, and a probe written after reading the diff is not a substitute for the clean room.
3. **Verify every candidate, once.** First merge the candidates that name the same defect (the same anchored lines, or the same failure reached from different lines) into one, keeping every source's evidence and listing every source in its `lanes`, so a defect three lanes found costs one verification, not three. Then write `<scratch>/verify.md` once: [verify-rubric](../pr/verify-rubric.md) and [reading](../pr/reading.md) copied in with `cat`, plus the same hard rules as the brief (the home's manual's and this skill's extensions', restated in full), each local gate's result, the PR number and repo, the worktree path, the head SHA and the base ref. Each candidate goes to a fresh verifier `Agent` whose prompt is that file's absolute path plus the finding. Batch related findings per verifier, at most two verifiers on a compact run; on a small run only blocker and fix-before-merge candidates get a verifier agent, and the orchestrator checks questions and nits against the rubric itself and says so in the Verification pass row; keep verifiers independent of the agent that produced the finding. The verifier scores 0–100 and returns the corrected failure scenario. Under `--quick` the inline pass verifies against the diff and says so. A failing probe's verifier also gets the probe file and re-runs its command on the head itself: a failure it reproduces and traces to the change is a finding, and one that comes from the probe or an ambiguous intent becomes a question (see [verify-rubric](../pr/verify-rubric.md)). Every probe row, held or failed, goes to the report's `outcome` data, and a probe that settles a stated criterion turns its `asked` row from `untested` into `met` or `not-met`.

   Every thread from foundation Step 1 that makes a checkable claim goes through the same verifiers, people's and bots' alike. Turn each into the finding shape first, with `lane: bot:<login>` for a bot (a person's thread keeps the lane that matches its subject), the claim, and `code:` copied from the head commit at the thread's anchor. Before verifying, mark any whose anchored lines changed since the comment and no longer hold the defect as `fixed`, and any bot claim that only restates a lint or formatter rule as `outdated`. A thread that matches a lane finding merges into it: the finding keeps one id, credits both, and carries `raisedBy` with the thread's link, so its paste is a reply on that thread that adds only what's new. A bot claim about security, privacy, auth, money movement, compliance, migrations, idempotency or concurrency is never dismissed on a reading alone. A code comment or an author's reply describing partner behavior is a claim too: check the partner's docs before it decides anything.
4. **Sort, dedupe, rank.**
   - **≥ 75** → a finding. Severity stays as the lane set it unless the verifier's evidence moves it.
   - **40–74** → a **question for the author**, rephrased as a question with what would settle it.
   - **< 40** → dropped, and listed one line each (claim, why it failed) under the report's "Dropped after verification" so the operator can rescue one. Never a bare count. The rubric already holds a protected subject at 40 unless something disproves it, so nothing protected drops on a hunch.
   - A real defect with `introduced: pre-existing` and no made-worse argument → one line under "Noticed, not this PR's problem", never a comment.
   - Duplicates were merged before verification (step 3); a verified finding whose `lanes` lists two or more independent sources is the strongest signal.
   - Rank: security/authz › data loss or corruption › a documented domain invariant › correctness › regression › performance › tests › conventions. A generated-code tell ranks by the failure it causes (an invented API call is correctness, a bent test is tests). A failing probe ranks the same way, by what it shows going wrong (a probe that oversells the last unit is data corruption, not tests). Within a rank, blast radius decides.
   - Every thread ends with one state, per [PR report](../pr/report.md) → Review → **conversation**. The human should never have to triage a thread the review already read, and the author never sees the same point twice.
   - **Verdict**, the first that applies in this order. `do-not-merge` when a blocker is unfixable in this PR's shape; `changes-requested` when a blocker or fix-before-merge finding stands; `needs-discussion` when nothing is broken but merging should wait on a product or design call a human must make first (an asked-versus-delivered gap, a case-against trade-off, or a Decisions row the operator would plausibly reverse; most Decisions rows are context, not blockers, so name the one that decides it); `approve-with-fixes` when questions remain, or nits the author should act on; `approve` when there are no findings and no questions, at most a few optional nits. Both halves count: probes that all hold never clear a standing finding from a reading lane, and a clean reading never clears a probe that failed on the head, since that failure is a finding until its verifier traces it to the probe.
   - When a linter or formatter failed on lines this PR introduced, its output is **one** finding with `lanes: [gate]` ("lint fails on the branch: N errors in M files, first three: …"), never one comment per line; failures already on the base go under "Noticed".
5. **Write the report** as [PR report](../pr/report.md) describes: the review's data, then the card and the page rendered from it. Write the `description.proposed` replacement last, once the findings settle, so it describes the code the author will merge and leaves the review's findings out. Read [comment style](../pr/comment-style.md) before writing the first comment. The page is what the operator reads beside the PR and pastes from, not a transcript of the analysis. The slug is `pr-<n>-<short-topic>`, the title `PR #<n> (<author>): <verdict in one clause>`, and the tags `['pr-<n>', '<author>', '<domain>', 'review', ...]`.

   **With `--draft`** (or the closing question's yes), the review goes on GitHub as the operator's pending review, per [foundation](../pr/foundation.md) → Drafting on GitHub: each finding's and question's paste comment on its anchor at the head, a reply on each thread the review answers (on a re-review: each of the operator's threads, with what the new head shows, fixed with its anchor or still failing with the failure), and the summary. In a stack each comment goes on its layer's PR. The verdict stays the operator's: approve or request changes is chosen when they submit, and the reply says which the review would pick.
6. **Tear down** (foundation → Teardown). On a teammate's PR the probes go with the worktree, and a failing one travels in its finding's comment as the reproducer. A self-review on the operator's own branch never tears down, but its probes are deleted by their exact paths all the same, unless the operator asks to keep them as tests.

**Where the operator left off.** Once they have started pasting into a GitHub review, or ask which comments are pending or posted, fetch `github_pr_comments`, save it as it is, and run `sync` then `write` ([PR report](../pr/report.md) → Writing it, step 6). Answer from the counts it prints, and name any finding marked stale: its pasted text is older than the page.

**Reply:** in chat, after the report is saved, in exactly this shape. The operator acts on it from the terminal without opening the page, so it reads at a glance: the verdict and the link first, one short line per item, the detail left to the page. Nothing else, and the report is not repeated.

```
<banner>

### <verdict badge> · PR #<n> (<author>): <the PR's title>
<the PR's url>

<the report's summary, at most two sentences>

**Must fix**
1. 🔴 **<what goes wrong, ten words at most>** · `<path>:<line>`
   <one line, 25 words at most: who or what it hits, with a real number>
2. 🟠 **…** · `<path>:<line>`
   …

**Also** <n> questions · <n> nits · <n> already raised
**Since <date>** <n> fixed · <n> still open · <n> moved

**Summary comment**
> <the summaryComment>

**Checks** probes <n> hold · <n> fail · <n> not run · CI <✅ green | ❌ red | ⏳ running> at `<short sha>` · <each local gate that did not run, with its reason in eight words at most>

**Next** <the one action> → <link>
📄 <page path> · worktree <removed | kept (<reason>)>
```

- **The verdict badge** is the button the operator presses on GitHub: `approve` → `✅ Approve`; `approve-with-fixes` → `✅ Approve with comments`; `needs-discussion` → `💬 Comment, hold the merge`; `changes-requested` → `🔴 Request changes`; `do-not-merge` → `⛔ Request changes, do not merge`.
- **The items** are the top three in the page's order, each marked by severity: 🔴 blocker, 🟠 fix-before-merge, ❓ question, ⚪ nit. The heading is **Must fix** when any blocker or fix-before-merge stands, **Worth asking** otherwise, and the section is left out when there is nothing. The second line is the consequence, never the evidence: the evidence is on the page. On a re-review, an item still open from the last one ends `(still open)`. In a stack, the items sit under a `PR #<layer>` line each.
- **Also** counts what the page holds beyond those three; **Since** appears only on a re-review, from `sinceReview`. A zero count is left out, and so is a line with nothing in it.
- **The summary comment** is quoted as it goes on GitHub. When it is the long overview (a stack, an architecture section), only its first line is quoted, followed by `(full overview on the page)`. With no summary comment, the section is left out.
- **Checks** is one line. When the operator can run a missing gate themselves, its command follows in its own code block, never inline in the sentence.
- **Next** is one line: drafted on GitHub, `Submit the pending review as <the badge's action> (<n> comments · <n> replies · summary)` with `<url>/files` (foundation → Drafting on GitHub, step 5), plus the summary to paste if the box opens empty (step 3), any `skipped` line and the paste text with no pending form; not drafted, `Paste from the page, then submit as <the badge's action>` with the PR's link; blocked by a pending review at an older head, `Submit or discard your pending review, then say "draft it"` with `<url>/files`, and the saved review is sent then with nothing run again.

Then the closing question ([foundation](../pr/foundation.md) → Ending), with these options: **Draft the review on GitHub** as a pending review (as `--draft`) · Nothing, I'll paste.
