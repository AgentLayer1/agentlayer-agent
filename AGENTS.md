# agentlayer-agent — Agent Guide

The `agentlayer` plugin: an MCP server, hook handlers, a CLI, skills and mods that turn an agent CLI (Claude Code, Codex, Antigravity) into a personal agent with a markdown brain in its home directory. [CONTRIBUTING.md](CONTRIBUTING.md) has the contributor how-tos (adding a skill or a tool, local plugin testing, the demo dashboard); this file is what to know before changing code.

## Layout

| Path | What |
| --- | --- |
| `src/server.ts` | MCP server entry (stdio). Registers `TOOLS`, gates every tool on the home, enforces `askOnly` |
| `src/cli.ts` | CLI entry: hooks, the status line, and terminal commands. Dispatch only; `HELP` lists every verb |
| `src/tools.ts` | The tool registry: one import per domain's `tool.ts` |
| `src/config.ts` | Home paths (resolved live, never frozen), plugin identity, timezone |
| `src/bootstrap.ts`, `src/test.ts` | The server's first import (settings env), and the test preload that pins a throwaway home |
| `src/<domain>/` | One folder per domain or pack: `api`, `appstore`, `browser`, `calendar`, `database`, `footprint`, `github`, `heartbeat`, `helpdesk`, `home`, `hosts`, `keystore`, `knowledge`, `live`, `media`, `messages`, `movein`, `notes`, `packs`, `proposals`, `reports`, `responsibilities`, `seed`, `seo`, `sessions`, `slack`, `status`, `tasks`, `upgrade`, `video`, `work`, `workstations`, `worktree` |
| `src/workstations/sidebar/page/` | The web sidebar's page: classic scripts and one stylesheet, inlined into `<HOME>/dashboard.sidebar.html` on each dashboard rebuild, and shown by the Mac app straight from the plugin. It opens from disk, so no ES modules and no `fetch()`; its data arrives as scripts it polls |
| `src/hooks/` | Session start (context, banner), the shell guard, and `handlers.ts`, which speaks each host's hook protocol |
| `src/notices/`, `src/statusline/`, `src/roadmap/` | Banner and prompt-row notices, the status line, roadmap data |
| `src/shared/` | Cross-domain code only. A module with one consumer lives with that consumer |
| `src/contracts/` | Repo-wide tests: manifests, mods, skills, the old-name sweep, the tool registry, the CLI's home and settings resolution |
| `skills/<name>/` | `SKILL.md`, `references/`, and `scripts/` (with their tests beside them) |
| `mods/` | In-process Claude Code mods; tested with `claude plugin test mods`, not `bun test` |
| `templates/` | Files scaffolded into a new home |
| `hooks/claude.json`, `.claude-plugin/`, `.codex-plugin/`, `.agents/plugins/` | Host manifests and marketplaces |
| `.antigravity-plugin/`, `hooks.json`, `mcp_config.json`, `rules/` | The Antigravity plugin: Antigravity loads the checkout in place, from the plugin root. `rules/antigravity.md` is generated (`bun src/hosts/adapters/antigravity/rule.ts sync`) |

## Tools

Each domain exports one `tools: ToolDef[]` from `src/<domain>/tool.ts`, built with `defineTool` from `@/shared/tool-def`. A small domain declares its tools there; a domain whose tools sit beside their logic (`github`, `database`, `browser`, `seo`) keeps those files and its `tool.ts` concatenates their arrays. A new `tool.ts` gets one import line in `src/tools.ts`. `src/contracts/tools.test.ts` fails on a module exporting `tools` that never reaches the registry (a sibling file a domain's `tool.ts` forgot included), a duplicate name, or an `askOnly` tool missing from init's baseline `permissions.ask`.

`src/status/collect.ts` imports the registry lazily, because the registry reaches it back through the status tools. Keep that import inside the function.

## Adapter families

Where the plugin meets something that comes in kinds (the operator's workstation, the agent host, a helpdesk, a secret store), the kinds are adapters behind one contract:

```
src/<family>/
  contract.ts      what an adapter is
  registry.ts      the list, and the only file that imports an adapter
  command.ts       the family's CLI group, when it has one: `<family> <verb>`, `<family> <adapter> <verb>`
  adapters/<name>.ts, adapters/<name>/   one adapter; a folder's entry is named for its role (workstation.ts, host.ts, connector.ts)
```

The families are `workstations` (the Mac app, the Mac's notifications; the web sidebar lives in it too), `hosts` (claude, codex, antigravity), `helpdesk` (pylon, supportcandy), `keystore` (system) and `video` (explainroo; the built-in film is the family's fallback, not an adapter). Which adapter is in use is read from the machine and the session (where it runs, what is installed, what is configured), never assumed by name. `src/contracts/families.test.ts` holds the layout and fails on a new import of an adapter from outside its family; the hosts' older direct imports are listed there and only shrink. A new workstation is its folder in `src/workstations/adapters/` and a line in the registry. Terminals (cmux, Rex) are the Mac app's to open, never adapters here. A stored name (`mac`, `system`) never changes.

## The work model

`src/work/` is the one read of a home's projects and tasks: `buildWork()` scans the task files once, and a rebuild hands the result to everything it redraws. It holds facts only (no counts, no "overdue"); `work/views.ts` owns every rule derived from it (overdue, due soon, stale, the queue, project loads), each taking the day it reads against. Rules the sidebar shares (due words, the task order, which goals a card shows) live in `work/due.ts` and `work/order.ts`. The dashboard, TASKS.md, `task_scan` and the sidebar's entry all go through it. Code that needs tasks or projects takes the model it's handed in a rebuild, or calls `buildWork()` elsewhere, and derives through `views.ts`, never scanning task files or copying a rule.

## Paths that never move

Installed homes store absolute paths to `src/cli.ts` and `src/server.ts` (the status line in `.claude/settings.local.json`, the Codex hooks and MCP registration in `.codex/`), and `statusline/setting.ts` and `skills/init/scripts/codex-setup.ts` match `src/cli.ts` literally to recognise their own entries. Moving either breaks every existing home. `const HELP` stays in `cli.ts`, since the dashboard parses it from the file. `src/config.ts` is imported by path from skill scripts and from the `finances` skill.

Skill scripts import plugin source by relative path (`../../../src/shared/naming`), so a moved `src/` module means updating them too; typecheck covers `skills/**/*.ts`.

## Commands

| Command | Does |
| --- | --- |
| `bun install` | Dependencies, plus Chromium through the postinstall hook |
| `bun run typecheck` | `tsc` over `src/`, `skills/**/*.ts` and `test/` |
| `bun test` | Every test under `src/`, `skills/` and `test/` (mods excluded) |
| `claude plugin test mods` | The mods' tests |
| `claude plugin validate --strict .` | The manifests and the mods as Claude Code reads them, type-checking the hooks module; a deprecated setting shows up here first |
| `bun src/server.ts` | Boot the server; expect `MCP server started — tools=<count>` |
| `bun src/cli.ts help` | List the CLI verbs |

The gate before any commit is `bun run typecheck && bun test`, chained, never piped through `tail` or `grep`. Read the pass and fail counts: a pass needs a positive count, and the test-file count shouldn't drop.

## Rules

- **Bun only** for scripts and dependencies. Build paths with `node:path`, never by string.
- **Secrets go through `@/shared/env`.** Read a secret with `await secret('KEY')`, where you use it: a key whose `.env` line is an `@secret:` reference is read from its store on the first call and shared after, and `env()` throws for it, so a missed `await` fails loudly. A new secret key joins the logger's `SENSITIVE_KEYS` in `src/shared/log.ts`, which `isStorable` reads with `AGENT_DB_*` (a test fails on a `secret()` key outside it). Config that is never a secret reads with `env()`; a test fails on any other `process.env` read. Ask whether a key is set with `isDeclared()`, which never reads a store. Hooks and the dashboard never call `secret()`: a store can answer with a system dialog, which would hold them until the host cancels. Store adapters live in `src/keystore/adapters/`, and only `adapters/system.ts` calls `Bun.secrets` (a test fails anywhere else).
- **Writes and deletes go through `@/shared/home-files`.** The server, hooks and CLI run outside the sandbox an agent's shell is held to, and that shell can make links in the home, so a plain `node:fs` write could follow one out of it. The module has `node:fs`'s names and refuses a link that leads outside the home and the folders the operator granted, or into a hidden part of either. Before handing a path in the home to another program or to `openSync`, pass it through `writable()`. A test fails on a write or delete taken from `node:fs` in what those three run: `src/`, init's and upgrade's scripts and the browser flows. Code they start from anywhere else joins the test's list.
- **A tool that hands back a file's contents asks `readable()` first** (`@/shared/readable`): the server reads past the host's own Read rules, so the home's deny list is checked there, links followed.
- **Tests never touch a real home.** `src/test.ts` points `AGENT_HOME` at a temp tree; a suite that needs its own sets `AGENT_HOME` and restores the preload's value afterwards. A run that skipped the preload (started outside the checkout, so `bunfig.toml` was never read) throws at its first home read.
- **A change that can break sessions goes in a sibling worktree; size doesn't decide it.** Homes load the plugin from this checkout live: every hook call runs `src/cli.ts` fresh, and every session start boots `src/server.ts`, which imports each domain's `tool.ts`. A half-done or wrong change to the hooks (`src/hooks/`, the guard), the server's boot path (`server.ts`, `tools.ts`, `bootstrap.ts`, `config.ts`, `src/shared/`), `mods/`, or the manifests (`.claude-plugin/`, `hooks/`, `hooks.json`) can stop sessions starting or block every shell command, the one making the change included, and so can a move or rename that leaves imports broken between steps. That work gets its own worktree (the `setup-worktree` skill) and lands on `main` once its gate passes. Everything else is edited on `main` at any size: skills and their references, templates, docs, tests, the sidebar page, and changes inside one domain's own logic, where a typecheck before the next session start covers the one way it can break the server (a load-time error).
- **No real names in shipped files**: placeholders (`acme`, `Ada`) in skills, templates, tests and the CHANGELOG. `src/contracts/names.test.ts` also fails on the plugin's former name.
- **Product docs are host-neutral**: skills named bare, "your host" for the CLI, host-specific steps in per-host tabs.
- **Frontmatter the plugin writes is flat** (scalars and lists of scalars): structured data goes in the body, where a person can read it.
- **Generated HTML pages share their chrome**: the theme switch (`src/shared/theme.ts`) and the diagram viewer (`src/shared/diagram-viewer.ts`) are synced into templates with `bun <file> sync`, and their tests fail until a template carries the current block.
- **A project's dashboard is a section of the root dashboard**: `projects/<slug>/dashboard.html` is rendered from a template that puts `{{HOUSE}}` first in its `<style>` (the palette and shell in `src/shared/house.ts`, never a copy) and adds only its own pieces after it, never restyling a house rule (a variant like `.statstrip.stacked` goes in the house), with `sideBanner` heading its sidebar (given `home`, its wordmark leads back to the dashboard) and every tab shaped like a root page (title, line, stat strip, ruled sections). The template is listed in `src/contracts/pages.test.ts`, which holds it to that; [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-project-page) walks through one.
- **A retired `.state/` path gets cleared**: a change that stops using a file or folder in a home's `.state/` adds it to `RETIRED` in `src/home/leftovers.ts` in the same commit, with a check that what's there is ours, and every upgrade from then on offers to delete it.
- **A host gap is a capability row**: a change that works around something a host can't do adds or updates that host's row in `src/hosts/contract.ts` in the same commit, so `hosts status` lists every gap.
- **Releases go through the `release` skill**: the version, the CHANGELOG entry with its `### Upgrade` block for home migrations, and the tag are one act. A pushed tag never moves.
