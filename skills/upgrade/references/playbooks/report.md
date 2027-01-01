# Report (Step 6)

## Step 6 — Run the `skill` steps, then report

**First, does this session need a restart?** It does when `bun install` ran, or the update pulled new MCP-server
code: the running server holds the OLD code until the harness (Claude Code or Codex) reloads. Then run no `skill`
step; the report names each, with its reason, to run after the restart. Otherwise invoke each `skill` step's skill
now, via the Skill tool, in order.

**Then the report, which ends the upgrade.** Nothing runs after it, a sync included: that is the operator's to start,
and the banner and the heartbeat remind them. One concise summary:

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
- each host Step 0c kept as `absent`, in one line: this home is still set up for it, and everything works without it
- **Codex hooks re-trust, whenever the regeneration reported `changed: true`:** "Run
  `/hooks` in your next Codex session from this home and trust every agent entry (the report's `entries`);
  until then Codex starts without the agent's context and captures nothing." Verbatim, every time.
- last, what to do next: the restart when one is needed, with the `skill` steps that wait for it, then "Run
  `/agentlayer:sync` when it suits you, to bring the memory and the dashboard up to date."

**Mention the first-session lag when the harness version moved.** Claude Code's built-in
auto-mode default only takes hold from the *second* session after an upgrade that
introduces it — the first one still starts in Manual. Operators read that as the upgrade
having broken something, or as auto mode silently failing. One line in the report heads
it off; skip it when only the plugin (not Claude Code) moved.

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
