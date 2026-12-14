# Suggest: what the agent could take on

Read-only until the operator picks one.

## Gather the evidence

- **Work that keeps coming back:** `task_query` for overdue and stale P0/P1 tasks, and tasks re-opened or re-created under similar titles.
- **Asks repeated across sessions:** the last two weeks of `knowledge/raw/sessions/` (Grep for "check", "remind", "every", "again", "keep an eye"), and the Pending list in `knowledge/memory/index.md`.
- **Reports that recur:** `reports/index.md` lines of the same kind on a rhythm (a weekly sweep, a monthly close) that a person starts by hand.
- **Queues already set up:** a helpdesk queue (`projects/*/helpdesk.md`), GitHub repos in the home's settings, App Store reviews.

Leave out what an existing responsibility owns (`responsibility_status`).

## Offer the top four

Each one as the operator would hear it, with its evidence:

- **Trigger, watch, hand-back:** what starts a run, what it checks, what it hands the operator ("Every weekday at 8: check overdue P1 tasks; propose the next step for each; you pick").
- **Why this one:** the evidence, with one real instance (a task id, a session date, a report).
- **What it needs:** a command, a pack, a setting, or nothing.

Best first: the one that saves the most repeated effort with the least reach. Ask which to take on (AskUserQuestion with the four; its "Other" answer covers none); a pick runs [new](new.md) with its answers filled in from here.
