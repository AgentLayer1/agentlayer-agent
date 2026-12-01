# Tidy

One item from the brain audit, handed over by a tidy proposal: check it, ask one question, apply the answer, stop. It skips Begin and Finish: there is no scorecard and no report for one item.

A tidy only removes, closes, rewrites or confirms. It never adds a rule, a skill, a task or a line.

## Step 1 — Find the item

Run the audit and find the row whose `key` the prompt names:

```bash
bun "<plugin root>/skills/self-review/scripts/brain-audit.ts" --home "${AGENT_HOME:-$PWD}"
```

The row lives in `quality.closedRefs`, `quality.duplicates`, `quality.heartbeatNoise`, `surfaces.broken` or `tasks.stale`. When it's gone, or its `hash` changed, the item was already handled or rewritten since: say so in one line and stop.

## Step 2 — Verify

Check it on the machine as the [brain pass](brain.md) does (its Step 2), so the question carries evidence:

- **A line about finished work** (`closedRefs`): confirm each id's status with `task_get`.
- **A line said twice** (`duplicates`): read both lines. A line pointing at an article is not a copy of it.
- **A broken pin**: search `reports/` for the missing file's name.
- **A dormant task**: read its last thread entries.
- **A heartbeat report**: just read it.

When the check shows nothing is wrong (the ids reopened, the "copy" only points at the other line), say so, record it as kept (Step 4), and stop.

## Step 3 — Ask once

Ask one question (`AskUserQuestion` under Claude Code; a numbered list under Codex): the item, one line of evidence, and your recommendation first, marked `(Recommended)`.

| Item | Options → what you do |
|---|---|
| Line about finished work | **Rewrite to the outcome** (a few words) · **Drop** · **Keep** |
| Line said twice | **Cut the copy** → keep it where it's owned (the task, the article, the manual), delete the other or make it a pointer · **Keep both** |
| Heartbeat report in memory | **Delete** · **Keep** |
| Broken pin | as the brain pass's table: **Fix the link** · **Unpin** |
| Dormant task | as the brain pass's table: **Keep, this month** · **Park** · **Cancel** · **Already done** |

A line in `## Learnings` or `## Open Questions` of the memory index is the compile's: never edit it there. The fix lands on the line's source (the feedback log is append-only, so a Learnings fix is a `capture` correction), or the answer is Keep. Quote the line as it read before you change it.

## Step 4 — Record and stop

A **Keep** that changes nothing on disk gets an `asked` entry in `<HOME>/.state/review.json`, merged in and keeping every other key: `"<key>": { "date": "<today>", "answer": "keep", "hash": "<hash>" }`, with the key and hash as the audit emitted them (a task's hash is empty). The audit then leaves the item alone for 90 days. Leave `brainLastRun` as it is: that marks the monthly pass, which this isn't.

End with one line saying what changed: `Rewrote the memory line about pw-045 to its outcome.` or `Kept fp-015 for this month.`
