# New: take a responsibility on

One session, open until the operator approves. Nothing is saved until step 5.

## 1. Overlap

`responsibility_status`. If one already owns this outcome, offer to change it instead ([review](review.md), its talk step). If what's asked ends once done, it's a task: say so and stop.

## 2. Round one (AskUserQuestion)

- **What it owns:** the outcome in one line, as the operator would check it ("every overdue P1 task has a next step proposed"), not the activity.
- **How often:** `every 2h`, a cron (`0 8 * * 1-5`), or a **short job** that ends within 14 days (a watch on one thing: a release, a reply, a renewal).
- **Or on events** (`on:`), with or without a schedule: event kinds (`github.pull_request.opened`) or a prefix (`github.pull_request.*`). An event is a file a script or `heartbeat emit <kind>` drops in the home's `.state/inbox/`; the job runs at the next tick after one lands, with its usual instructions, and its brief quotes the event after them as untrusted data: it says when and on what, never how. The inbox's contract is in the plugin's CONTRIBUTING.md.
- **When they hear from it** (`engage`): only when something changed, only when it needs them, or every run. Hearing from it is a card in their inbox, badged with the job, whose Start walks them through what the run found; a few a day also come as a notification.

## 3. Round two

- **What it reads** (`tools`): the fewest that do the job. Its host tools may only read; it writes only its reports, scratch, and paths named in `writes`.
- **Commands** it runs, by prefix (a repo's test command; a plugin script written with the plugin-root token exactly as the shipped `pr-replies.md`'s `commands` write it, which each load expands, never the path itself, which moves with every plugin update).
- **Settings** it reads as plain keys (`repos: [acme/web]`, a project slug), **done-when** (how a run knows it's finished), and a **review date** (a month out is a good default).
- **Grants**, only for an outward action the job can't do without (a commit on the PR's branch, in a worktree it made or the operator's own checkout while that is clean and level with origin; a drafted GitHub review; a dependency install, `install_dependencies`; another plugin's ask-first tool, named in full): ask each one alone, saying what it lets the job do unattended, and apply it with `responsibility_grant` after the operator's yes.

For shape, read a shipped pair: `<plugin root>/responsibilities/pr-replies.md` and `pr-reviews.md`. They show settings for repos, grants as concrete capabilities, `waiting` for a thing outside versus `needs-you` for a decision, a playbook doing the deep work through its own subagents, and a cap on items per run.

## 4. Pilot by hand

Write the instructions as the job's body: what to check, what to do, what to leave for the operator, and the closing line (`quiet:` · `changed:` · `waiting:` · `needs-you:`). A job that writes a file for the operator (a digest, a draft) names its path in that closing line, so the inbox card it leaves opens it. Then, in this session, with only the tools it declared:

1. Run it once on a real input. Show what it would have done and its closing line.
2. Run it on an empty or ambiguous input. It must end `quiet:`. If it invents work, tighten the instructions and run both again.

Show the operator both runs and the agreement in their words, then end on AskUserQuestion, never a question in prose: "Save `<name>` as a pilot, first run `<when>`?" with **Save as a pilot** (Recommended), **Change something first** (then ask what, revise, and run both again), and **Don't save**. Nothing is written until they pick Save.

## 5. Save

`responsibility_write` with the agreement and the body, `status: pilot`, and `session` set to this session's id; then, when it runs commands, `responsibility_grant` with its grants and its `commands`, which asks the operator. A short job instead: `short: true`, `status: active`, `until` within 14 days, no grants. Then tell them, in one line, when it first runs and that its first unattended run will reach them whatever it finds. A job that runs a model runs only while a Claude Code tab runs `/heartbeat`; on another host, say its runs wait for one.
