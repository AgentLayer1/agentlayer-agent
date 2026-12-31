# Report and sync (Steps 6–7)

## Step 6 — Report

**Send this now, as a message of its own, before Step 7 makes any call.** The sync ends on its own output, so a
report kept for after it never reaches the operator. One concise summary:

- version moved `vBASELINE → vINSTALLED`
- applied: deps / settings / files / mandatory merges (list them)
- asked: optional merges and what the user chose
- skipped: anything already current
- backup path
- any `manual:` notes still needing the operator's hand — **quoted verbatim** from the
  CHANGELOG or the generated report, never paraphrased: a note the operator cannot act on
  by copy-paste is a note that gets skipped
- the baseline's `changes` and `manual`, and the Codex wiring's `notes`, each line as printed; stay silent when
  there are none
- each `restore` line, from the baseline and from the Codex wiring, in a fenced block, with one sentence: run
  it in your own terminal if this home won't open, before changing anything else in it
- **Codex hooks re-trust, whenever the regeneration reported `changed: true`:** "Run
  `/hooks` in your next Codex session from this home and trust every agent entry (the report's `entries`);
  until then Codex starts without the agent's context and captures nothing." Verbatim, every time.

**Mention the first-session lag when the harness version moved.** Claude Code's built-in
auto-mode default only takes hold from the *second* session after an upgrade that
introduces it — the first one still starts in Manual. Operators read that as the upgrade
having broken something, or as auto mode silently failing. One line in the report heads
it off; skip it when only the plugin (not Claude Code) moved.

## Step 7 — Settle with a sync

The upgrade may have changed settings, rules, or pulled new skills/tools; a sync
recompiles knowledge, refreshes the dashboard (clearing the "upgrade available"
badge now that the baseline is stamped), and regenerates the briefing against the
new state. So the last step, once the report is sent, is a full sync.

**Ordering matters when deps or MCP-server code changed:** the running MCP server
still holds the OLD code until Claude Code reloads, so a sync now would run against
the stale server. Therefore:

- **If `bun install` ran this session, or the update pulled new MCP-server code** →
  do NOT sync yet. Tell the user to **restart / reload the harness (Claude Code or Codex) first**, then run
  each `skill` step's skill (`/agentlayer:<skill>`, in order, with its reason), then `/agentlayer:sync`.
  (End the skill here with that instruction.)
- **Otherwise** (HOME-only changes — settings, rules, templates) → invoke each `skill` step's
  skill via the Skill tool, in order, then the `sync` skill as the final step.

## Notes

- **Idempotent.** Re-running with no new releases is a no-op ("already up to date").
  Every action skips work already done.
- **The home's git is the operator's, not yours.** Don't commit the home — surface
  the backup path and let them review/commit (homes are often local-only).
- **Source of truth for content is the current `templates/`.** The CHANGELOG tags only
  say which files changed and how aggressively to apply; never invent content not in a
  template.
- First run on a pre-feature home (onboard mode) is the real onboarding path every
  existing user takes — there are no shortcuts and nothing is hand-seeded.
