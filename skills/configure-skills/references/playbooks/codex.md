# Codex

## Set up

Runs this agent in OpenAI's Codex from this home as well. Open `<plugin root>/skills/init/references/playbooks/codex.md` (init's Step 7c; read its `$PLUGIN_ROOT` as the plugin root) and follow it from "Generate them with the `codex_setup` MCP tool" to the end of the step, without its opening question: picking this row was the yes. Then show the operator three things: the `codex_setup` report, the user-level note verbatim, and the trust step (trust the folder, then trust the agent's hooks under `/hooks` in their first Codex session here). On a set-up row, re-running the walk regenerates the same files, keeping the operator's own values. Removal isn't offered: the wiring is the home's `.codex/` folder, which the operator can delete themselves.
