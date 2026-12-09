# Self-review: options weighed and rejected

Read before proposing a new mechanism for the feedback loop. Each of these was considered and turned
down; reopen one only with evidence its reason no longer holds.

| Option | Why not |
|---|---|
| A learning loop that writes a new skill after a long session | With dozens of tool calls a session, any "this looks reusable" trigger fires constantly. Each added skill is one more description in context and one more thing to keep current, and instructions should shrink as models improve. The loop subtracts between sittings; it doesn't grow the prompt surface |
| Cutting skills that rarely run | A shipped plugin can't drop skills over one operator's usage. What a home can prune is its own memory, manual, rules and tasks |
| A "3 repeats in 30 days" bar before a correction becomes a rule | Misses patterns that recur monthly |
| Per-turn reminders of the rules | Costs context on every turn |
| Separate learnings files with keys | The feedback log and its compiled `## Learnings` already do this |
| "Approach switch" or token-anomaly signals | No clear yes/no, so no check a pass can apply |
