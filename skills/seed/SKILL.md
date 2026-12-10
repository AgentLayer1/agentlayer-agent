---
name: seed
description: >
  Hand this agent to a teammate, or take one on. Export zips its persona and setup (manual, chosen
  concepts, project READMEs, custom skills, MCP servers, packs) for a fresh home to import, everything
  personal left behind, after an interview and a per-file review. Import overlays a bundle with a dry
  run first, then the credential checklist. One-shot, not a sync. Triggers on "export the agent
  for <teammate>", "make a seed bundle", "get my team on this agent", "import this seed", "apply the
  bundle from <teammate>", a *-seed.zip handed over, or /seed.
allowed-tools: mcp__plugin_agentlayer_agent__seed_scan, mcp__plugin_agentlayer_agent__seed_export, mcp__plugin_agentlayer_agent__seed_import, mcp__plugin_agentlayer_agent__codex_setup, AskUserQuestion, Read, Bash(ls *), Bash(cat *), Bash(grep *), Bash(test *)
---

# Seed

A seed bundle is a plain zip that forks one agent's persona and setup into another home. Everything in it becomes the recipient's own; nothing stays linked to the source.

## Help

`/seed help` (or "what can seed do?") asks for the menu: reply with [help](references/help.md) exactly as written and stop.

## Start

Match the ask to a playbook below, open it, and follow its steps in order; both have gates that are never skipped. A path to a `*-seed.zip` is import. A bare `/seed` replies with [help](references/help.md) and stops.

## Playbooks

| Ask | Playbook |
|---|---|
| "export the agent for <teammate>", "make a seed bundle", "get my team on this agent", `/seed export` | [export](references/playbooks/export.md) |
| "import this seed", "apply the bundle from <teammate>", a `*-seed.zip`, `/seed import <path>` | [import](references/playbooks/import.md) |

## Every time

- **Nothing leaves or lands unreviewed.** Export zips only after the operator approves the exact file list; import writes only after its dry-run plan is confirmed.
- **Export's never-in-a-bundle list has no exceptions,** whatever the operator ticks in the interview.

## Reply

Export ends with the bundle's path and the recipient's one-line instruction; import ends with the credential checklist.
