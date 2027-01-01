# New: take a responsibility on

One session, open until the operator approves. Nothing is saved until step 5.

## 1. Overlap

`responsibility_status`. If one already owns this outcome, offer to change it instead ([review](review.md), its talk step). If what's asked ends once done, it's a task: say so and stop.

## 2. Round one (AskUserQuestion)

- **What it owns:** the outcome in one line, as the operator would check it ("every overdue P1 task has a next step proposed"), not the activity.
- **How often:** `every 2h`, a cron (`0 8 * * 1-5`), or a **short job** that ends within 14 days (a watch on one thing: a release, a reply, a renewal; see [A watch](#a-watch)).
- **Or on events** (`on:`), with or without a schedule: event kinds (`github.pull_request.opened`) or a prefix (`github.pull_request.*`), or the end of another job that runs a model (`job:<name>:changed`, which a home's own copy that `replaces` that job raises too; a card or check job raises none, and a run started this way starts no further job). An event is a file a script or `heartbeat emit <kind>` drops in the home's `.state/inbox/`; the job runs at the next tick after one lands, with its usual instructions, and its brief quotes the event after them as untrusted data: it says when and on what, never how. The inbox's contract is in the plugin's CONTRIBUTING.md.
- **When they hear from it** (`engage`): only when something changed, only when it needs them, or every run. Hearing from it is a card in their inbox, badged with the job, whose Start walks them through what the run found, and on a Mac a notification with it.

## 3. Round two

- **What it reads** (`tools`): the fewest that do the job. Its host tools may only read; it writes only its reports, scratch, and paths named in `writes`.
- **Commands** it runs, by prefix (a repo's test command).
- **Settings** it reads as plain keys (`repos: [acme/web]`, a project slug), **done-when** (how a run knows it's finished), and a **review date** (a month out is a good default).
- **Nothing that acts on a repo or posts for the operator** (a commit, a merge, an install, a drafted review or reply): a job that finds such work posts a card (`proposal_add`) whose Start runs it in an attended session, where every step asks. The shipped PR jobs work this way.

For shape, read `<plugin root>/responsibilities/morning-brief.md`: the tools it reads, a few commands, and instructions that run a skill. A job that proposes cards lists `proposal_add` and keys each card by what it's for; `tasks.md`'s instructions show how (its `handler` is the plugin's own code, which a home's job never names).

## A watch

A short job waits for one thing to happen. Settle three more points before writing it, and put each in its instructions, since a run knows nothing of this session:

- **Where to look:** every place the answer could arrive, not only where it was asked. A reply may come by another thread, another person or a file.
- **What counts as news,** and what doesn't ("a date is news; an automatic reply isn't").
- **What ends it:** the event itself, seen where it happened. Someone saying it will happen isn't it.

A run ends `quiet:` while nothing has changed, `changed:` on news that doesn't settle it, and `done: <what happened>` once it has, which leaves one card and retires the job. Three failed runs in a row pause it with a card saying why.

## 4. Pilot by hand

Write the instructions as the job's body: what to check, what to do, what to leave for the operator, and the closing line (`quiet:` · `changed:` · `waiting:` · `needs-you:`, and `done:` for a watch). A job that writes a file for the operator (a digest, a draft) names its path in that closing line, so the inbox card it leaves opens it. Then, in this session, with only the tools it declared:

1. Run it once on a real input. Show what it would have done and its closing line.
2. Run it on an empty or ambiguous input. It must end `quiet:`. If it invents work, tighten the instructions and run both again.

Show the operator both runs and the agreement in their words, then end on AskUserQuestion, never a question in prose: "Save `<name>` as a pilot, first run `<when>`?" with **Save as a pilot** (Recommended), **Change something first** (then ask what, revise, and run both again), and **Don't save**. Nothing is written until they pick Save.

## 5. Save

`responsibility_write` with the agreement and the body, `status: pilot`, a `category` picked from what it owns (`engineering`, `planning`, `briefings` or `brain`; none when nothing fits, so it never hides under a wrong filter), and `session` set to this session's id; then, when it runs commands, `responsibility_commands` with its `commands`, which asks the operator. A short job instead: `short: true`, `status: active`, `until` within 14 days. Then tell them, in one line, when it first runs and that its first unattended run will reach them whatever it finds. A job that runs a model runs only while the heartbeat has a runner: Claude or Codex in Oppi for Mac, a Claude Code tab on `/heartbeat`, or `heartbeat run --engine=codex` in a terminal. With none, say its runs wait for one.
