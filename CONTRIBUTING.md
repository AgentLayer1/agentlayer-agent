# Contributing

Pull requests and issues welcome. Below is what we look for and the dev loop. [AGENTS.md](AGENTS.md) covers the source layout, the paths installed homes depend on, and the rules a change has to keep.

## Welcome contributions

- **New skill packs** that ship as opt-in via `/agentlayer:configure-skills`
- **New MCP dispatch tools** for external services (must follow the existing read-mostly + key-gated pattern)
- **Broader platform testing & hardening** — the agent runs on macOS, Linux, and Windows (native via Git Bash, and WSL2); more real-world testing and platform-specific fixes are welcome
- **Documentation improvements**, more use-case examples, screenshots
- **Translations** and regional-compliance notes

Open an issue before architectural changes — the agent's contract with `<HOME>/` markdown is intentional and worth preserving.

## Dev setup

```bash
git clone https://github.com/AgentLayer1/agentlayer-agent
cd agentlayer-agent
bun install         # installs deps + downloads chromium via the postinstall hook
```

Verify the MCP server boots:

```bash
bun src/server.ts
# expect: "agent MCP server started — tools=<count>"
```

Type-check:

```bash
bun run typecheck   # runs `tsc`
```

Verify a hook script:

```bash
bun src/cli.ts session-start --hook-protocol=claude
# expect: JSON with `systemMessage` and `hookSpecificOutput` keys
```

## Local plugin testing

From inside Claude Code:

```text
/plugin marketplace add /absolute/path/to/agentlayer-agent
/plugin install agentlayer@agentlayer-dev
```

After edits, run `/reload-plugins` inside Claude Code to pick up changes without restarting. New skills or hook scripts may require a full `/exit` and relaunch.

- **Test an install in a throwaway config.** Point `CLAUDE_CONFIG_DIR` at a `mktemp -d` folder in its own terminal tab. A `marketplace add` against your real config clashes with the dev marketplace your own agents run from, and removing it pulls the plugin from every agent on it.
- **Refreshing a client takes two steps.** `/plugin marketplace update <name>` refreshes the catalog only, and the installed plugin stays pinned until the plugin itself is updated, which happens only when `.claude-plugin/plugin.json`'s `version` changes. When a client stays stuck, uninstall and reinstall to force a clean fetch into a fresh cache folder.
- **Never hard-code a cache path.** Installs land in `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>`. Dropping `version` makes this worse, because the folder then falls back to the commit SHA, which changes on every push. `${CLAUDE_PLUGIN_ROOT}` resolves only in the plugin's own hooks and in a loaded `SKILL.md`. It is dead text in a user-settings hook. When a script must find the cache, take the newest folder (`ls -d …/*/ | sort -V | tail -1`): with several versions cached, a bare `*` glob makes zsh fail with "too many arguments" and makes bash pick the lowest.
- **A deny glob can't start with `**` when the first folder in its path starts with a dot.** `permissions.deny` Read globs use gitignore matching, and there a leading `**` never enters a first path segment that starts with a dot, so `Read(**/.state/secrets/**)` matches nothing. Anchor at the filesystem root instead (`Read(//**/.state/secrets/**)`). The sandbox's `denyRead` uses a different matcher, so it takes the project-relative `.state/secrets`. Check a deny by being denied: a test that asserts the glob's text proves nothing.
- **Bun ignores a changed `HOME`** (`os.homedir()` reads the real one), so a script that reads user config takes its folder as a parameter (`--claude-dir`), or its tests read the real files.
- **PowerShell parses `@(Bareword, $x)` as an error**, since a bareword starts argument mode. A script's `$Script:X` is the same variable as its `-X` parameter. Run the Windows suite in PowerShell, because neither shows up from bash.

## Adding a new skill

1. Create `skills/<your-skill>/SKILL.md` with frontmatter:
   ```yaml
   ---
   name: your-skill
   description: One-line description of what it does and when to invoke it
   allowed-tools: <comma-separated list of tools the skill needs>
   ---
   ```
   Every skill is model-invocable: a skill the operator has to remember the slash name for is a skill they won't use, so the description front-loads the words people actually say (`Triggers on "…"`). Only a first-run wizard, a release cut, a whole-brain rewrite, and the two skills a session is opened on (`init`, `release`, `rename-agent`; the heartbeat's wake `proposals` and the sidebar's `discuss`) set `disable-model-invocation: true`, plus `agents/openai.yaml` with `policy.allow_implicit_invocation: false` (Codex ignores the frontmatter flag) and the one-line operator-only guard those carry. A pack skill stays model-invocable too: its playbooks name the key they need and stop at the first missing-key error, and anything that bills per call spends only on an explicit ask. Related skills are one skill with playbooks (`skills/<name>/references/playbooks/*.md`, a routing table in `SKILL.md`, a `references/help.md` menu), not siblings: `briefing`, `goals`, `seo`, `seed`, `project`, `attention` and `engineer` are the pattern.
2. Write the skill body as a markdown protocol the orchestrating Claude follows.
3. If the skill uses an MCP tool that needs a permission grant, add the tool name to the `permissions.allow` list in `skills/init/references/playbooks/settings.md` so new installs get it pre-granted.
4. **Scratch files get a `mktemp` name, never a hand-picked one.** `$TMPDIR` resolves to `/tmp/claude-<uid>` — it's per-**user**, not per-session, so every Claude Code session running concurrently on the machine shares one directory. A fixed path like `$TMPDIR/prompt.md`, or one keyed only on a run parameter, will be silently overwritten mid-read by another session doing the same thing. Use `mktemp "$TMPDIR/<prefix>-XXXXXX"` (or `mktemp -d` for a directory); both work under the sandbox. No session-id env var is exposed, so there is nothing native to key off instead.
5. Test by re-running `/reload-plugins` and invoking the skill explicitly.

A skill that is part of the agent's standing capability set lives here in plugin source, never in one operator's `.claude/skills/`. Output meant to re-orient someone (session cards, digests) gets real sentences, three to five per item, not metadata fragments.

## Adding an MCP tool

1. Define it in its domain's `src/<domain>/tool.ts`, which exports one `tools: ToolDef[]` array. Use `defineTool({ name, description, inputSchema, handler })` from `@/shared/tool-def`. A new domain gets its own folder and `tool.ts`.
2. A new `tool.ts` gets one import line in `src/tools.ts`, the registry the server and the dashboard read. `src/contracts/tools.test.ts` fails on a module exporting `tools` that never reaches the registry, a duplicate name, or an `askOnly` tool missing from init's baseline `permissions.ask`.
3. Add the tool name to the `permissions.allow` list in `skills/init/references/playbooks/settings.md` (use the `mcp__plugin_agentlayer_agent__<tool_name>` prefix). Pack-gated tools go in the matching `configure-skills` walk instead of the init baseline.
4. `bun run typecheck` and `bun test` must pass before submitting.

In the `mcpServers` entry of `.claude-plugin/plugin.json`, `env` entries hold only host-owned interpolations (`${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`) or literal values. A server already inherits the session's environment, so never redeclare a user variable as `"X": "${X}"`.

**Why some work lives in a tool.** The host's shell sandbox limits where a command can write and which hosts it can reach. The MCP server starts with the session as an ordinary process, outside that sandbox. So when a step must write where the sandbox refuses (another repo's `.git`, an install target), the fix is a tool, never a wider sandbox. When a write lands inside the allowlist (the home, `$TMPDIR`), plain shell is simpler.

- **Never let a child process inherit the server's stdio.** A child that writes to the server's stdout corrupts the JSON-RPC stream. Capture its output and return it as data (`src/worktree/setup.ts`).
- **Return structured results:** `{ ...fields, steps[] }`, where each step carries `ok` and the tail of its output. Callers then act on the signals instead of parsing prose.
- **Take generic parameters, not special cases for one consumer.** A repo's quirk belongs in the caller's arguments (`extraInstalls: [subdir]`), not hard-coded in the shared tool.
- **The dashboard redacts credentials by env key name** (`SECRET_KEY_RE` in `src/status/collect.ts`). A tool that adds a new credential prefix adds it to that pattern too, or a passwordless URL leaks onto the page.

**Tests never touch a real agent home.** The root `bunfig.toml` preloads `src/test.ts`, which pins `AGENT_HOME` to a fresh throwaway tree for the whole run, so a suite that resolves a config path can't write into anyone's brain. A suite needing its own fixture home just sets `AGENT_HOME` (paths and secrets both resolve live, so import order doesn't matter) — save the preload's value and restore it afterwards rather than deleting the variable, or later suites fall back to resolving from cwd.

## Writing a mod

The mods in `mods/` run in-process in Claude Code, and `claude plugin test mods` tests them. The engine enforces most of these rules when a mod loads, and its test kit misses several of them, so a green test is not proof.

- **A mod is a safety net, not a permission system.** A mod has the user's full permissions, and its `$.fs` and `$.process` calls bypass deny rules, so a plugin mod only ever denies or asks, never approves. Hard blocks stay in permission rules. A throwing hook fails open unless its `.catch` denies. Hooks have a 10-second budget. Organizations can allow managed mods only (`allowManagedModsOnly`).
- **Every behaviour a mod enforces also lives in the manual or the CLI.** Mods draw nothing in `-p`, the SDK, IDE panels, cloud sessions or Remote Control, and other hosts have no mods at all.
- **Context a mod injects stays stable within a session.** Otherwise every request pays full price for the prompt cache.
- **One hooks module per plugin** (`hooks/claude.json` → `../mods/hooks/register.ts`). Features split by file, not by mod.
- **One unmatched hook per event per module.** A second hook on the same event needs a matcher, which may be an object pattern with a RegExp on a field.
- **Write `on(...)` at the call site.** `on` passes only to functions named at a file's top level or imported, never through an object. `$` is followed only into functions declared in the same file, never across an import or through a property or callback. Shared files hold the pure logic, and each feature file makes its own `$` calls.
- **A state atom written with `update()` is declared in a `const` of the file that writes it.**
- **Run the CLI from `$.session.root()`, not the session's cwd,** which a shell `cd` moves. Anything that needs Bun or the filesystem logic goes through `src/cli.ts … --json`.
- **Command names:** a built-in name is refused. So is a name shared with one of the plugin's own skills, and that refusal throws inside `session.start`, which loses every command registered there. `src/contracts/mods.test.ts` fails on a clash.
- **A registered tool's `result` is text or content blocks, never an object.** The live engine refuses an object, but the test kit accepts one, so return `JSON.stringify(payload)` and `JSON.parse` it in tests.
- **Normalize every path a tool call names before comparing it.** Inputs carry `dir/.` and `a/../b`, and a fake keyed on exact strings hides the bug.
- **`session.compact` doesn't always mean a compaction happened.** It also fires with trigger `precompute` and can come back `{ skip }`. Reset context-keyed state only on `manual`, `auto` or `plugin` with no skip.
- **`$.prompt.submit` refuses text starting with `/`.** Use `$.command.run({ command })`, which Claude Code queues until the session is idle. From inside a hook, defer it with `$.clock.after(0, …)`, because the hook holds the turn.
- **Session state starts empty after `/clear`.** `/clear` and `/resume` also change the session id, and `session.start` fires once per process. To follow "this running process", keep a copy of what must survive in module variables and write it back into session state when the token there differs (`mods/heartbeat/runner.ts` keeps the token, the last answer and the guard's memory this way).
- **A repeating timer goes through `repeat` (`mods/shared/repeat.ts`), never `$.clock.every`:** a refused period ends an interval silently, and a one-minute one never fired in a live session. `repeat` arms a fresh `clock.after` each period. A timer that must keep running still needs a second clock that notices and restarts it, as the runner's watchdog does.
- **`$.agent.spawn` runs none of the plugin's own hooks,** so the spawned agent's id comes only from the spawn's answer. A `tool.call` handler can return `{ deny }` and sees `agentId`, which is how a mod scopes tools per agent. `omitClaudeMd` starts an agent without the home's manual.
- **Env names passed to `$.env.get` must be string literals,** or `claude plugin validate` fails.

**Code Mode is a separate feature, still unprobed with these mods.** Claude Code's experimental Code Mode runs model-written JavaScript that calls tools from one REPL call. Open questions: a scripted shell call may reach the guard as `cd 'app' && …` without the `cd` carrying over, which would make the guard false-positive. A hook's `result.context` may go to the script and not to the model. Whether `tool.call` fires for each scripted call is unverified. There are no plans for a Code Mode inside the MCP server, since it would run model-written code outside the sandbox.

## Reading the web

The threat: a context that holds private data, untrusted page text and a way out (a query, a URL) can be talked into leaking. Each piece of the design removes one of the three. Readers (`agents/researcher.md`, the heartbeat's scout) get only a code-checked brief and no home files. `web_read` (`src/browser/page.ts`) is the one guarded reader. Page text comes back wrapped as untrusted (`src/shared/untrusted.ts`). Model-written pages pass `src/shared/page-guard.ts`: a parsed check, plus a Content-Security-Policy.

- **A reader that can also read files is a file reader.** Web-only tools and local tools stay separate tools.
- **Two checks of one rule drift apart.** A case-insensitive schema over a case-sensitive path normaliser once let `HTTPS://../..` become a local path. Fix it with one code path, not a second guard.
- **Check where a request lands, not what was asked for:** a public page can redirect to localhost.
- **Still open:** DNS rebinding between `web_read`'s own lookup and the browser's, and the engineer skill's PR and sweep pages, which carry no CSP (they are code-built from structured data).

## Hosts

The home is the agent's identity and the host is replaceable. One harness-neutral `AGENTS.md`, plus a thin bridge per host, keeps the same home working on every host. A model is a setting inside a host, so a new model costs a settings file and an eval, and a new host costs an adapter (`src/hosts/`). Native packages go to the frontier labs' own harnesses, since each lab tunes its harness to its own model. Open-weight models run through Claude Code behind `ANTHROPIC_BASE_URL`, which Anthropic calls unsupported: fine for evals, weak as a promise to customers. OpenCode is out, because its in-process plugin API already broke once. Without it every host is a shell-hook host. The long tail of editors loads Agent Plugins, which carries skills and MCP servers only, with no context, capture or guard.

- **Claude Code keeps its bridge** (`.claude/CLAUDE.md`), even though it can fall back to `AGENTS.md`. Dropping the bridge would push `@` imports into the neutral manual, where Codex renders them as literal text, and would tie boot to a user setting and a host version.
- **A code repo's manual loads on demand.** No Claude Code mechanism loads an added directory's `CLAUDE.md` lazily: `additionalDirectories` grants file access only, a home rule's `paths:` glob didn't fire inside an added directory, and the shell-env flag plus `--add-dir` loads it eagerly at launch. So the manual's read-on-demand list names the repo's `AGENTS.md`.
- **A reviewer model is not an ask-list.** Codex's `auto_review` is a classifier and once refused an ordinary commit and a push the operator had named. The deterministic equivalent is the rules file `codex_setup` writes, plus a human.
- **A host's own config folder stays read-only to the agent,** because an agent that can rewrite its config can lift its own denies. That is why wiring is written by MCP tools (`codex_setup`, `wiring_write`).
- **Approval-gated tools prompt through each host's own rules,** not MCP elicitation. Elicitation has had reports of being auto-rejected or silently declined on Codex, conflicting reports on Antigravity, and would mean two prompts per call. MCP server `instructions` are left unset: the skills already name the tools, and the text would cost every session.
- **Open for Codex:** no `tool_timeout_sec` (it defaults to 60 s); the `.codex-plugin` `interface` block lacks `logo`, `brandColor` and the policy URLs, and its `shortDescription` is over 30 characters; `SessionEnd` is capped at 3 s, where an async `Stop` capture would be safer; Codex runs skills from a version-keyed cache while hooks and MCP run the live checkout.
- **Open for local models:** a session against a local model behind Claude Code keeps every hook, skill and rule. What it risks is on the model's side: reliable tool calls across the full tool list, a context window big enough for the home, and the features Anthropic serves (web search, caching, the auto-mode classifier). The proposed test is a throwaway home that finishes a real `sync`.

## Sessions and the brain

- **Join on identities that survive reboots and resumes:** the session id, and a host's panel UUID. Never use recyclable keys: tty names, surface numbers, title glyphs, or a verdict that outlives its evidence. Prefer the host's structured records to rebuilding state from transcripts.
- **The roster states facts, never verdicts.** `sessions roster` (`src/sessions/roster.ts`) joins each host's transcripts (`scanSessions`) to the home's live files by host and session id, keeps a live session with no transcript yet, and counts the files it couldn't read. Its git facts come from a session's own worktree, read once per repository through `listWorktrees`; a main checkout's edits belong to no one session, so they never become a row's fact. It reaches no network, so the heartbeat's `--brief` read stays free of git and GitHub. The radar and the roster share one session summary (`src/sessions/info.ts`).
- **Another Claude session is addressed by its title, not its id.** `ListAgents` lists every home's sessions by title with a ref that isn't the session id, so the orchestrator's Tell sends only to a session open in this home whose title is listed exactly once.
- **Capture is lossless, compile is editorial, and the session tail is short-term recall.** Keep the three apart. A just-in-time compile at session start was built and then removed: one day's file needed several long model passes, and its lock blocked every new session for minutes. The fix was a bounded tail read straight from the day file (`SESSION_TAIL_BYTES` in `src/config.ts`), not a new cache.

## Refreshing the demo dashboard

The public demo at agentlayer.one/demo/dashboard is rendered from a fictional home (Acme's agent Ace, operator Alex Chen) that `skills/dashboard/scripts/demo-home.ts` seeds from the real templates, dated relative to now. Rerun it whenever the dashboard or the templates change:

```bash
bun skills/dashboard/scripts/demo-home.ts --out <site-repo>/public/demo/dashboard.html \
  --avatar <site-repo>/public/demo/assets/ace-avatar.jpg
```

It renders in isolation (its own `HOME`, environment, and working directory), rewrites every temp and machine path to `/home/alex`, and refuses to write if any real path survives. The docs screenshots are taken from that file with `browser_screenshot` on `file://…/dashboard.html#<page>/<subtab>`.

## Adding a project page

A project page is a project's own dashboard, `projects/<slug>/dashboard.html`, and it should read as a section of the root dashboard, not a second product. The root finds it by convention (a Surfaces link in its sidebar and a Dashboard link on the project's card) and opens it in the same tab, so the page's wordmark steps back. The finances page (`skills/finances/references/dashboard.html`, rendered by `skills/finances/scripts/page.ts`) is the worked example.

| Piece | Where it comes from |
| --- | --- |
| Palette, type, sidebar, stat strip, section rules, sub-tabs, chips, tables, corner, tooltip | `{{HOUSE}}`, first in the template's `<style>`: `HOUSE_CSS` from `src/shared/house.ts` |
| Theme switch | `{{THEME}}` in `<head>` and a `#theme-slot` in the `.corner` |
| Wordmark and the agent's tag, and the way back | `{{BANNER}}`: `sideBanner()` with the agent's name, emoji and colours from `src/shared/agent-name.ts`, and `home: '../../dashboard.html'` so the wordmark leads back to the dashboard |
| Chart colours | `--c1` to `--c8` and `--c-other`, checked on both themes; texture, not a colour, for "none" |
| A page with its own layout (the attention page) | `{{HOUSE_TOKENS}}` alone, first in its `<style>` |

The shape is the root's: the sidebar groups the page's tabs under `.nav-group` headings with emoji icons and counts, and each tab opens with an `h1` and its `.sub` line, then a `.statstrip` of that tab's numbers (`.statstrip.stacked` when they're money, wider than a count), then `.section`s whose `h2` carries the rule. A tab switch calls `history.replaceState`, never pushes, so back leaves the page instead of walking its tabs, and nav is click-routed because Obsidian's viewer swallows in-page anchors. The page makes no external requests and carries its data in a JSON block. A rule the page needs that a later page would want too is a variant in the house, never an override in the template. Add the template to `PROJECT_PAGES` in `src/contracts/pages.test.ts`, which then fails until the page takes the house style first, keeps no palette of its own and restyles no house rule.

## Proposals, notes and the heartbeat

Three words, kept apart: **the heartbeat** is the home's clock, `heartbeat tick`, which decides what runs; **proposals** are sessions it prepares, **notes** are findings it sends, and both are **messages** to the operator, decided the same way (Start, Later, Dismiss) with `messages decide` and `/message`.

Proposals are sessions the agent prepared and waits on a yes for: Start opens a fresh session that runs the proposal's prompt (in cmux, a focused tab in the workspace the sidebar picked, else beside the session that pressed it), Later brings it back at 08:00, Dismiss drops it. The deck is the heartbeat's channel: any responsibility whose tools hold `proposal_add` feeds it under its own name, which is each card's badge, and keeps its own lane current. There is no target size; the waiting cap is per responsibility.

| Piece | Lives in |
| --- | --- |
| The core: ledger (`.state/ledger/proposals.json`), the rules (dedupe by `source`, a waiting cap of 10 per responsibility, each retiring only its own cards, Later, decide once per id), `proposal_add`, the `proposals` CLI | `src/proposals/` |
| Start, Later and Dismiss for every kind of message: `decideAmong` and `reopenAmong`, which proposals and notes wrap over their own ledgers rather than writing their own | `src/messages/decide.ts` |
| The launcher contract (`SessionLauncher`: `locate`, `start`), the launchers, and the one home redraw (`redrawHome`). A Start no launcher can reach (outside cmux) writes the prompt file and hands back the command, leaving the card waiting | `src/sessions/launch.ts`, `src/adapters.ts` |
| The tick: the pure `decide`, `tick` around it, the view, the inbox, when the brain needs a refresh and why (`refresh.ts`, `rules.ts`), the brain's cards (`tidy.ts`; the refresh's brief is `refreshTask` in `tick.ts`), the `heartbeat` CLI (`tick`, `status`, `emit`) | `src/heartbeat/` |
| The job book, the job kinds, agreements and their `on:`, each run's agent, brief and policy, the `responsibility` CLI | `src/responsibilities/` (`ledger.ts`, `kinds.ts`, `schema.ts`, `runner.ts`, `command.ts`) |
| The runner: the lock, the pulse and reconcile (`runner.ts`), the guard (`guard.ts`), `/heartbeat` and `/message`, the band, the heartbeat's three agents (`agents.ts`: the brain refresh and the two scouting agents, which the tick hands out whole), the mod's reading of what the CLI writes, and `healthOf`, the one health rule every surface uses (`contract.ts`) | `mods/heartbeat/` |
| The card method a feeder's brief carries, the tasks job's gate and summary line | `src/responsibilities/proposals.md`, `src/responsibilities/tasks.ts` |
| Taking one on, suggesting some, and reviewing what runs: the interview, the hand-run pilot with the empty case, the inventory and reset prompts | `skills/responsibilities/` |
| The one card model every job is drawn from (`gatherCards` → `ResponsibilityCard`), and its lanes, pure data in `mods/` because a mod imports only from there | `src/responsibilities/{status,view}.ts`, `mods/shared/lanes.ts` |
| Where the view is drawn: the dashboard's Heartbeats page (Now, Jobs, Runs; it reloads `.state/cache/heartbeat.js` each minute and stays read-only), the cmux sidebar's Heartbeats shelf (a search-row button that swaps the sessions for the cards, through cmux-custom-manager's `shelves`: the jobs on duty under the heartbeat's health, then the ones off as the dashboard groups them: paused, with Resume, and offered, with Turn on, which talks one through), `/heartbeat list` for a tab without the sidebar, each session's status line, and the runner tab's band | `src/status/heartbeat-page.ts`, `src/cmux/sidebar/responsibilities.ts`, `src/statusline/`, `mods/heartbeat/heartbeat.tsx` |
| Each session's live state (`.state/live/sessions/`): Claude's `session.state` mod, the other hosts' guard, policy and capture hooks, and the dashboard's Live now | `src/live/`, `mods/live/`, `src/hooks/handlers.ts` |
| Notes: the ledger (`.state/ledger/notes.json`), the rules (at most 3 a day, a source not repeated for two weeks or once dismissed, open for a week), `note_add`, the adapters' contract, the lenses and each scouting run's brief (`notes brief`) | `src/notes/` |
| Deciding any message by its id, whichever ledger holds it | `src/messages/command.ts` |
| The cmux launcher (Start as a focused tab) and the Manager's INBOX (the messages section in code), proposals and notes in one list scoped to the selected workspace's agent | `src/cmux/launcher.ts`, `src/cmux/sidebar/messages.ts`, `src/cmux/sidebar/heartbeat.ts` |

The core never imports an adapter (a test fails if it does); `proposal_add` and the CLI take `LAUNCHERS` from `src/adapters.ts` and call `redrawHome` after a change. With no launcher that can reach the session, Start prints the command to run by hand.

**Adding a workstation** (a terminal, an editor, an agent app): write a `Workstation` (`src/workstations/contract.ts`) in its own pack, each part optional: a `launcher`, an `alert`, a `notes` adapter, `announce` for new proposals, `refresh` and `joined` for a view of its own, and `places`, the links the web sidebar shows when it is open inside it (`?host=<name>`). Add one line to `WORKSTATIONS` in `src/adapters.ts`; the launcher, note and alert lists, every redraw and the sidebar feed's `places` derive from it. cmux's is `src/cmux/workstation.ts`.

**Reading a home from another app** (a companion panel, a launcher): `.state/cache/sidebar/data.json` is what every sidebar shows of the home, with each workstation's `places`, rewritten owner-only and only when it changes, so watching the file is enough. cmux's sidebar is the exception: its runtime has no file or network access (cmux 0.65.2's `SidebarRuntime.js` bridges only scene updates, commands, logging and the clipboard), so its `refresh` pushes a copy into the sidebar's own file, which cmux reloads.

**Adding a launcher**: add its place to the `SessionPlace` union and `parsePlace` (`src/sessions/launch.ts`), and give its workstation a `SessionLauncher` (`locate` from the environment the CLI inherits, `start` beside the place `locate` returned, from the prompt file without putting the prompt or the home's path in a shell string).

**Adding a note adapter** (Slack, email): write a `NoteAdapter` (`name`, `available`, `deliver`; `always` to run whatever the setting says, `group` to stand in for the others in the group) in its own pack, and add it to `NOTE_ADAPTERS` in `src/adapters.ts` (or to its workstation, when it belongs to one). The report adapter always runs; `AGENT_NOTES_DELIVER` (comma-separated adapter names) narrows the rest.

**Scouting keeps the web and the home apart.** It is off by default: configure-skills' notes walk drafts `knowledge/public.md`, writes it once the operator approves it, and sets `AGENT_NOTES_SCOUT=true` in the home's settings (`note_add` works either way when a session calls it). `notes brief` picks the lens in code (`pickLens`). A home lens (`brain`, `waiting`) runs in the `home-lens` agent (`mods/heartbeat/agents.ts`: the home's read tools, the plugin's task, GitHub, helpdesk and App Store reads, and `note_add`; no web search or page reader), so ticket and review text never sits beside a way out. A web lens runs in the `scout` agent (`mods/heartbeat/agents.ts`: the plugin's `web_search` and `web_read`, which hand back page text marked untrusted, the host's WebSearch as a fallback, and `note_add`, nothing else, and no CLAUDE.md, so none of the home's manual, identity or memory is in its context), spawned on a brief the code builds from `knowledge/public.md` alone (`src/notes/brief.ts` refuses emails, long numbers and links that aren't plain https). The run carries either agent's whole definition, like every run. Its guard refuses a search or fetch carrying an email or a private name: a folder name, not generic and not in its brief, of the home, the folders its settings grant, or any folder the runner's session sees (`Seen.folders`). No model is offered either agent or can start one, their reports never reach a conversation, and their own tools run unasked. A home without `public.md` runs home lenses only. `/heartbeat scout` in any Claude Code tab, or `heartbeat emit scout`, asks for one pass at the runner's next tick; `notes brief` records each lens it hands out, so a lens that finds nothing still yields its turn. A note's Start opens a session on what the card showed (the title, body, next step and sources, which the scout may have written) under a drafts-only line the code adds; the operator reads the card before choosing Start. The home lens's brief names the operator's `extensions/skills/notes.md` when the home has one; the scout can't read it, so a rule for web lenses goes in the brief's facts.

**The tick** is the whole heartbeat: `heartbeat tick`, safe to call any number of times, from cron with no Claude open, from the runner tab, or both. It reads the inbox (the 100 oldest files, rejects counted, so a flood of bad files waits for later ticks), then runs `decide` (`src/heartbeat/decide.ts`) once, under the book's lock, against the runner lock as it stands under that lock: a tick that gathered before another tab took over starts nothing for the old one. Nothing slow runs under the lock: the inbox read, everything a run is built from (the open sessions, the tools, the tasks summary, the scout's lens and brief), the cards, reports, alerts and the brain's audit all happen before or after it; inside it the tick reads only the book and the runner lock. Every cause a job has in one tick (its schedule, the interval, the chain, Run now, its `on:` events) makes one candidate, keeping the strongest trigger and every event, so each job is decided once. `decide` is pure: from the book, the agreements, the events, the runner, what the runner saw, the open sessions and the time, it returns the next book, the runs to start and the effects (cards, reports, alerts, status changes, events consumed). Each rule is a test in `decide.test.ts`. While another session in the home was active within the interval (55 minutes unless `/heartbeat <duration>` sets another), the tick refreshes the brain when `refresh.ts` gives a reason (an inbox capture, new feedback or three sessions to absorb, at most hourly; else six hours on with anything to compile), with one retry and never during a sync. The scout starts beside the brain when notes are on, and `tasks` after it; otherwise the interval runs `tasks`, which skips with no model call while nothing it reads has changed. Then come schedules (raised only for a job with no live run, so one still running never queues the slot it runs), `on:` events and Run now, one agreement job at a time (Run now first, then in the order the jobs began to wait) and none while the brain runs, under the daily caps, and no model work for two minutes after a gap in the ticks (over 7 minutes, past the 5 an idle runner waits); card jobs need no model and post regardless. A card is claimed in the locked decision, as a run keyed by its job and the slot it came due in, so a second tick sees it taken; the card is posted after the lock, and the claim's end recorded by its id. A post that fails lets the claim go for the next tick; a claim whose tick died is ended by the clock after 5 minutes, and the card waits for its next slot. Model work starts only in the live runner's own tick; a tick from cron still posts card jobs and ends lost runs, and leaves model work waiting, which the view lists. A run whose agent is gone, that no agent took within 5 minutes or that ran past its deadline ends as an error at the next tick; one whose runner stopped, or that `off` ended, ends as interrupted (its job left as it was, with no card, alert or report, judged from why it ended, never its text). That holds save that while settling after a gap no run is ended as its runner's, so the runner has two minutes to beat again. A job that stops running (paused, retired, past its term, its file gone) drops what waited for it, and a job held by its cap is skipped once a day, not every tick; a cap keeps a slot that carries events, which start the job the next day. A job no file defines keeps nothing in the book once no run of it is live, so a new job of its name starts fresh; a file that doesn't read still defines its job. Ends are keyed by run id, so recording one twice changes nothing. A run that speaks (a pilot's first, an alarming one, one that changed something it hasn't said before, or any run of a job that engages always) leaves a card in the inbox, badged with its job, holding its line and answer and the report the tick wrote for it; Start walks the operator through it, and a newer run's card retires the last (`src/heartbeat/results.ts`). A notification goes with it, at most ten a day. Card jobs post their own card and leave none.

**The runner** is the one Claude Code tab per home that ran `/heartbeat`; only Claude Code can spawn the agents a run needs. Each minute its pulse beats the lock, ticks with what it saw when there is news or the last answer's next time has come (its live agents, the runs they took, ends, worktrees, the folders its session sees), and reconciles: it spawns each run the answer hands it, once, by run id, registering the run's agent right before; a registration that fails spawns nothing. News is an inbox event, an end, a worktree, or a view whose book revision is newer than the one its last answer came from, with work waiting (cron's tick took an event into a slot), whichever of the two landed first; a run's end and a job run, paused or resumed in its tab tick at once. An answer that doesn't count the tab as the live runner changes nothing in it, and a tab that stops being the runner keeps nothing of its runs. A run's report stays out of the tab's conversation, so its context never grows. Of the heartbeat, the mod keeps only the lock, the pulse, reconcile, the guard and the one-line band. The guard (`mods/heartbeat/guard.ts`) holds every run, and every agent it starts, to the policy in the answer (an agreement's by its kind, `agent` or `tasks`), and on every tool call refuses a run past its deadline and checks that the lock is still this tab's: it is the only way to stop an agent, since the engine has none. A run's own agent that acts before its spawn's answer attached it is placed by its description and type; any other heartbeat agent no run holds is refused as ended. Reconcile checks the lock again after the registration, right before each spawn, so a tab replaced mid-pulse starts nothing. The lock is the tab's only while its last beat that landed is within 3 minutes, the rule the tick judges the runner by, so a tab whose beats stop landing loses its runs' authority at the moment a tick would end them. `/heartbeat off` stops the tab being the runner and answers at once, inside its hook's budget; then, after the tick in flight, it sends its last tick with `off` and only the ends its agents really reached: that tick ends every other run the runner holds, attached or not, once, as interrupted, and marks the book off; then the tab releases the lock, and a toast says how it went. The heartbeat reads off, not stopped, until any later tick (cron's or a runner's) clears the mark, after which it reads as that tick's health would.

**One writer per file** (paths under `.state/`):

| File | Written by | How |
| --- | --- | --- |
| `live/heartbeat/runner.json`, the runner lock | the runner tab | Compare-and-swap on the file's version, every minute. A lock 3 minutes stale is taken by exactly one tab; a tab whose swap misses stands down. It sits in its own folder, with `runs.json`, because 1.3's reader deletes any other JSON file directly in `live/`, and a session left open across the upgrade still runs it |
| `ledger/jobs.json` and `live/heartbeat/runs.json`, the job book's two halves | the tick | `updateBook`, under the one lock on `jobs.json`. `jobs.json` holds what should survive a restore and is tracked in the home's history: each job's history and last outcomes, `seenStatus`, `pilotSince`, `needs`, `skipped`, the tasks fingerprint, its kept worktrees, and the day's counts. `runs.json` holds what matters only while something runs, and stays out of history: each live run (its prompt, policy and worktrees), each job's pending slot with its events, the settle, wake and off clocks, the event ids taken, the brain's refresh retry (lost on a restore, which costs at most one extra try), and the book's revision, one more with every locked change. A live field that doesn't read as its shape is dropped with a warning, so the rest still ticks. `decide` sees them as one book. A status the operator changes in a job's file is noticed by the next tick |
| `cache/heartbeat.json` and its `.js` copy, the view | the tick | Rewritten whole. It records whether the runner was live at that tick (its beat within 3 minutes of it). Every surface reads it and judges health with `healthOf` (`mods/heartbeat/contract.ts`, which reaches nothing outside its body): the mod and the sidebar import it and the dashboard's page ships its source. Live while the last tick found the runner live and is within 7 minutes, so an idle runner's 5-minute ticks never read as no runner. Health is that one snapshot everywhere: `heartbeat status` and the dashboard build keep the last tick's runner and never judge the lock again, so after a runner tab exits every reader says live until the tick is 7 minutes old, then stopped, or no runner from the next cron tick |
| `inbox/`, one event per file | anyone | Staged in `inbox/.tmp/`, renamed in. The tick deletes the events its decision took and moves an invalid file to `rejected/` under a name of its own, its reason (with the original name) beside it; nothing deletes `rejected/` |
| The decks, `ledger/{proposals,notes,notices}.json`, and `cadence.json` | many | `updateJson` (`src/shared/update-json.ts`): a parse check and an atomic write under a lease that names its holder's pid. A lease is never taken from a process still alive (a 10-minute ceiling covers a reused pid), and the holder re-checks it right before writing, throwing instead if it was lost. A waiter gives up after 2 seconds, so the callback stays quick: no subprocess, no network |

**Job kinds** are one row each in `src/responsibilities/kinds.ts`; `kindOf` maps a job's `handler` to its row, and no handler means `agent`. Every rule reads the row, never the handler: a row holds only what is independent (built in, posts a card, queued, whether its brief quotes the events that started it, how Run now reaches it), and the rest derives from it (a queued job counts toward the home's cap, a card job needs no runner and may skip its pilot, a job the home agreed to needs a review and reports what changed or needs the operator).

| Kind | Is | Needs a runner | Queued, counts toward 40 runs a day | Reports | Run now |
| --- | --- | --- | --- | --- | --- |
| `agent` | A job a home or a plugin agreed to | yes | yes | when it changed something or is alarming; a quiet run or an ordinary wait writes none | a `run` event |
| `tasks` | Built in: proposes next moves from the task board | yes | no | when alarming | `/heartbeat now` |
| `scout` | Built in: notes from the home and web lenses | yes | no | when alarming | `/heartbeat scout` |
| `card` | Posts one proposal on its clock, with no agent | no | no | when alarming | its own clock |
| `check` | Runs plugin code on its clock, with no agent, posting a card for what it finds | no | no | when alarming | its own clock |
| `brain` | Built in, no file: the brain refresh | yes | no | never: its outcome goes to the view and its history, its audit to cards | `/heartbeat now`, when one is due |

**Adding a kind** is a row in `KINDS`. A kind that starts some other way than an agreement's agent gets its run's shape in `tick.ts`'s `buildRun`, beside `brainRun` and `scoutRun`, and its rules as tests in `decide.test.ts`.

**Adding a check** is code that needs no model: an entry in `CHECKS` (`src/responsibilities/checks/registry.ts`), keyed by the check's name, that loads its module lazily, and a shipped file of that name in `responsibilities/` with `handler: check` (only the plugin's own files may set a handler, so a home or team file can't point a job at code). A check returns a `CheckResult`: a note, the cards to post, and whether it looked; its run's line is `changed:` when it posts and `quiet:` when it doesn't. `runCheck` settles the job's cards in one change to the deck (`settleLane` in `src/proposals/rules.ts`, which run cards use too): one that looked retires its waiting cards it no longer posts, put off with Later or not, save those under a source prefix it lists as `unread` (a repo it couldn't read), and one that couldn't look keeps them all; its cards take none of the job's backlog. It runs after the book's lock through the card kind's claim, post and end, with no runner, so cron runs it too. It never throws: a check that fails, or whose cards can't be saved, ends its run on an error line and waits for its next run, and one past its 45-second budget (`CHECK_BUDGET_MS`, so a tick stays inside the runner's two minutes) ends quietly, keeping its cards. Keep anything that reaches out bounded within that (`updates` gives git 20 seconds), and take its reads as a parameter, so tests stand in for GitHub or the machine. A job of the home's or a team's with instructions that shares the name of a shipped job whose kind runs its own code (`readsBody: false` in its row: card, check, scout) is invalid until renamed, never silently turned into it. The preload allows git only local paths, so no test reaches a remote. Shipped: `updates` (the newest upstream release tag, worded for how the plugin is installed, `src/upgrade/install.ts`), `sync-due`, `ci` and `worktrees`.

**`.state` drawers.** The folder a file sits in says how it may go; every path lives in `src/config.ts`.

| Drawer | Holds | Deleted |
| --- | --- | --- |
| `ledger/` | What can't be rebuilt: the job book's durable half, the decks, and `layout.json`, which the upgrade that moved a home writes last | Never; tracked in the home's git, its locks aside |
| `cache/` | What its readers rebuild: the view, the lint report, the responsibility roots, the attention queues, App Store storefronts | Any time; the view comes back at the next tick, and until then the heartbeat reads off |
| `live/` | What matters only while something runs or waits: the runner lock and the job book's live half (`heartbeat/`), a file per session, capture's queue and conversations, started prompts, run scratch, the sync lock | `heartbeat/runner.json`, `sessions/`, `prompts/`, `scratch/` and `sync.lock` when nothing runs; never `heartbeat/runs.json` or `capture/`, which hold events and captures still waiting |
| `inbox/` | Events waiting for the next tick | Its events by the tick; `rejected/` by hand |

**The inbox** is the heartbeat's one input anyone can write. An event is one JSON file: `{ "v": 1, "id", "kind", "source", "at", "job"?, "data"? }`. `kind` is lowercase and dotted (`github.pull_request.opened`); the file's name is the writer's own (`emitEvent` gives each a random one), while a repeated `id` is dropped, so an emitter that reuses its source's own id can retry safely; `data` is flat and untrusted, and the file stays under 64 KB. A job runs when `job` names it (Run now is a `run` event) or when its `on:` matches the kind exactly or by a `prefix.*` (`matchesOn` in `schema.ts`). The run gets its usual brief, and after its instructions the brief quotes the events (each one's kind, source, time and data) in one untrusted fence: they say when and on what, never how. Several for one job make one run: every event since the job last ran waits in its one pending slot, up to 20, the oldest dropped first and counted, and the brief says how many were dropped. A Run now with no data adds nothing to the list. An event carrying data goes only to a kind whose brief quotes it (`agent`, `tasks`): the scout's input stays public and a card has no brief. An event no job wants is logged and deleted. **Adding an emitter:** plugin code calls `emitEvent` (`src/heartbeat/inbox.ts`), which checks the contract and stages the file, or `raiseEvent` (`src/heartbeat/command.ts`) for a data-less event only while a heartbeat ticks, as the full sync's `dashboard` call raises `sync.completed`; a shell runs `heartbeat emit <kind> [--job=<name>] [--data key=value …]`, which refuses while no heartbeat ticks; anything else writes the file under `.state/inbox/.tmp/` and renames it into `.state/inbox/`.

**The runner protocol.** A runner is whatever spawns the model work the tick hands out. Today's only one is the Claude Code mod (`mods/heartbeat/`), but the shapes are the contract another runner would implement, a different model's harness or an API-billed agent. The tick is the same for every runner; what a run carries is in Claude Code's terms today, so another runner translates them: the agent's type (`<plugin>:<name>`), its `model` (a job file's `model:` takes `haiku`, `sonnet` or `opus`), `omitClaudeMd` (a job's `context: lean`), and the tool names in its policy (the host's own, the plugin's as `mcp__plugin_<plugin>_agent__<tool>`, and the engine's `ToolSearch` and `SubagentHandback`, each from `mods/heartbeat/beat.ts`). A runner:

1. Holds `live/heartbeat/runner.json` (`RunnerLock` and `parseLock` in `mods/heartbeat/contract.ts`, which the CLI's `readRunner` uses too): a token of its own, beaten every minute; a lock 3 minutes stale is free to take. It claims and beats the file atomically (create only if absent, or compare-and-swap on what it last wrote), and treats its runs as its own only while the file still carries its token and a beat under 3 minutes old.
2. Ticks with what it saw (`Seen` in `src/heartbeat/decide.ts`) on stdin to `heartbeat tick`: its token, its live agents (`agents`, required: a run whose agent isn't listed ends as lost, so a `Seen` without the array is refused), the runs they attached to (`attached`, by run id), their worktrees, the ends (`ended`, by agent, with the closing answer; only `reason: 'answer'` means the agent answered, `reason: 'off'` ends its run as interrupted, and any other reason as an error), the open workspaces, every folder its session can see (`folders`, from every settings source, which the web scout's guard keeps out of its searches), and `off` on its last tick before it stops on purpose. The `Answer` carries the book's `revision` that tick's decision left, and the view carries the revision it was built from: a view newer than the last answer with `waiting` not empty means another tick (cron's) took work the runner should tick for.
3. Spawns each run the `Answer` (`src/heartbeat/tick.ts`) hands it, once per run id, checking its lock right before: it registers the run's agent from `agent.register` (name, description, prompt, tools, and optionally `model` and `omitClaudeMd`) and starts it as `agent.type` on the run's prompt. Every run carries that whole definition, the heartbeat's own three included, so a runner needs nothing else to describe it. `model` (`haiku`, `sonnet`, `opus`) is a hint that only the Claude runner reads today. It holds the agent and everything it starts to the run's `Policy` (`src/responsibilities/rules.ts`) until its end is recorded. A run whose `runner` isn't its token isn't its to spawn; a card's claim has none.
4. Reports each attachment, worktree and end on a later tick, and keeps an end until a tick that carried it succeeds, so a lost answer costs nothing. Every answer repeats the live runs this runner holds, attached ones too, without the prompt once attached: a run missing from a later answer has ended, and its agent is to be refused from then on. After a lost answer or a restart, a run whose agent already exists (the Claude runner finds it by the description `<job> · <run id>`) is attached, never spawned again. A run it never attaches within 5 minutes, or that passes its deadline, the tick ends as lost.

**Cron** keeps the heartbeat ticking with no Claude open, beside a runner tab or alone: `* * * * * AGENT_HOME=<home> <bun> <plugin>/src/cli.ts heartbeat tick`, every path absolute. Extra ticks change nothing.

**Adding a proposal source** is adding a responsibility: a file in a plugin's or the home's `extensions/responsibilities/` whose tools include `proposal_add`. Its brief then carries the card method and the open sessions, and its cards carry its name. A team plugin's file only proposes until the home switches it on.

## The cmux sidebar

The optional cmux pack lives in `src/cmux/`. The Bun side (`entry.ts`, `file.ts`, `lifecycle.ts`, `command.ts`) builds this home's entry from the work model (`src/work/`) and writes it into `~/.config/cmux/sidebars/agentlayer.js`, the one sidebar every home on the Mac joins. The sidebar's own code in `src/cmux/sidebar/` runs inside cmux, not Bun: its `tsconfig.json` has no Bun or Node types, so a call to either fails the typecheck, and it never builds a path (every path and URL arrives ready-made in its data). The panel is [cmux Manager](https://github.com/AgentLayer1/cmux-custom-manager) (`cmux-custom-manager`, a devDependency bundled into `dist/`): its header and tallies, its Sessions tab, and the sidebar's own tabs beside it through its `pages` option: Projects (`projects.ts`, with Goals, `goals.ts`, behind a switch on its search row), Reports (`reports.ts`) and Recent (`recent.ts`, fed by `src/cmux/recent.ts` and kept fresh by `mods/sidebar/`). Each shows the agent of the selected workspace (`scope.ts`). The INBOX on Sessions (`messages.ts`) lists the proposals and notes of the selected workspace's agent, or every home's when no agent can be told. A home whose runner tab cmux doesn't show gets a card that starts one through `sidebar/session.ts`: a focused tab in the selected workspace, or a new workspace in the home when none is selected or the selected one is remote (cmux doesn't mark a tmux mirror, which refuses the tab). The Projects page opens on the tasks summary, the `<!-- SUMMARY:START -->` block sync writes into TASKS.md beside the goals (the heartbeat's `tasks` job rewrites it once it's six hours old, `writeDashboard` keeps it; `src/work/summary.ts` parses it into the work model). Every task row and goal carries a faint Discuss icon (no hover of its own: per-row hover made long lists lag) that opens the same way on `/<plugin>:discuss task:<id>` or `goal:<horizon>:<n>`, the slash-only `discuss` skill: a brief, a conversation, then a choice of next move, with nothing built first.

**The home card** (`sidebar/home.ts`) is INBOX's `lead`, cmux Manager's slot for a host view pinned under a section's header: it shows even while INBOX is folded, isn't counted, and adds no section (a section of its own would add a tally to the header row and widen the panel). One card per agent in scope, under its emoji, with the heartbeat's health in a coloured word (Live, No runner, Stopped, Off, or Waiting on you while the runner's tab waits on a prompt) on INBOX's purple (grey while Off), what it's doing, and the newest action from the activity file. A tap brings the runner's tab forward; with no heartbeat it offers Start heartbeat, which opens in the workspace the operator is in. The Manager leaves the runner's own row out (`exclude`), since the card stands for it, and the Heartbeats shelf leaves the heartbeat's own status to it.

**Where a button types** (`heartbeatActions` in `sidebar/messages.ts`): into the home's console, never a Claude tab, so a tap can't land in a draft or a permission prompt. The console is `cmux console` (`src/cmux/console.ts`). It reads stdin in raw mode, so nothing echoes, keeps only whole lines that start the way the sidebar's do (a stray key or escape sequence before one is dropped), and runs only the sidebar's actions: `messages decide start|later|dismiss <id>` (only Start takes `--workspace=`) and `responsibility run|pause|resume|clear <name> --exact`, a job named exactly, never by a prefix. Anything else is refused. `q`, Esc and Ctrl+C close it, and so do three seconds with nothing to run (the wait starts when the last line is done, so a slow one is never cut short); closing releases its claim and its pane (`close-surface`), so cmux never asks to terminate it. It claims `.state/live/cmux/console.json` (`{ pid, surfaceId, workspaceId }`, `console-claim.ts`) with an exclusive create, so a home has one; a claim whose process is gone is taken over, and only the owner clears it. The sidebar finds it by that surface id wherever it moved (`consoleTab`), and a surface cmux shows an agent in is never it. With no console, a tap opens one with `initial_command`, which cmux runs rather than types: `surface.split` below the runner's tab while it's live, else `surface.create` in the workspace the home's sessions would open in, `focus: false` either way. The command is `env <cli> cmux console --run='<the tap's line>'`: cmux runs it as `bash -c "exec -l <command>"` in a shell that read no profile, so it must start with a program (`env`), never a builtin like `exec`, and name bun by its full path (`process.execPath`), since the operator's `PATH` isn't there; it leaves no shell behind. Focus goes back to the tab the operator was in within the same tap, never later. A second tap in the next 3 seconds says the console is opening rather than opening another. With no workspace to open it in, the tap copies the CLI's command. Every action records its outcome in `.state/cache/activity.json` (`src/shared/activity.ts`, newest five: `applied`, `requested`, `unchanged` or `failed`, with one line), shown as one line in the console (✓, ↻, ·, ✗), under the card it came from for ten minutes (a failure in orange) and on the home card. The home card shows the heartbeat's health, from the view baked into the sidebar's file at its last write, with cmux's own word on the runner's tab laid over it. Since cmux reads nothing else, two wrong states last a while:
- **"Tab is gone" for up to 3 minutes** after a runner tab dies while cron ticks: the view still calls the runner live until its beat is 3 minutes old, and only then does a tick change the health and rewrite the file.
- **"No runner" after cron stops:** nothing ticks to rewrite the file, so the card never learns the heartbeat stopped.

| Command | Does |
| --- | --- |
| `bun run cmux:build` | Bundle `src/cmux/sidebar/main.ts` into the committed `src/cmux/sidebar/dist/sidebar.js`. Run it after every sidebar change; a test fails while the file is stale |
| `bun run cmux:check` | Typecheck, rebuild, and run the pack's tests |
| `bun run cmux:preview --text` | Print what each page draws for the invented homes in `src/cmux/preview/fixture.ts` |
| `bun run cmux:preview` | Write `agentlayer-preview`, the sidebar drawing those homes with a frozen clock |
| `bun run cmux:screenshot` | Retake the screenshots: each page of the preview, cropped to the panel, in dark and light mode; `--window-demo` adds the whole window with made-up workspaces and groups; `--out <dir>` picks the folder; `--appearance dark` or `light` takes one mode only |

The tests mount the built sidebar on cmux's own `SidebarRuntime.js`, read from the installed app and never copied into the repo (it is GPL-licensed), and assert what each page draws and which cmux call each tap makes. Without cmux installed they skip.

To retake the screenshots, from a terminal inside cmux (its CLI answers nowhere else):

```bash
bun run cmux:screenshot --window-demo --out <docs-repo>/public/assets/cmux
```

The preview draws `src/cmux/preview/showcase.ts`: three made-up agents (🐙 Oppi, 🦄 Nova, 🦀 Scout), each with its own workspace and three more for its kinds of work, Oppi's six projects in every state, reports across four days, and goals. The tests use the smaller `fixture.ts`, whose exact texts they assert. It opens a window of its own, sized 1400×900, and does everything there:
- each page (Manager, Projects, Reports, Goals) shot and cropped to the panel by `src/cmux/preview/png.ts`, which finds the panel's edge in the image itself, as `cmux-sidebar-<page>.png`;
- with `--window-demo`, made-up workspaces and two groups in that window's left sidebar and a mock chat in its terminal (`demo.ts`), then the whole window as `cmux-workstation.png`.

Every command names that window, except `workspace-group create`, which runs inside it. It closes the window at the end, so no other window, workspace or group is touched. The one exception is the appearance: cmux has a single one for the whole app, so the run sets `app.appearance` in `~/.config/cmux/cmux.json` to dark, then light (light shots end in `-light`), and every cmux window follows for those seconds. The file is put back byte for byte at the end, on Ctrl-C too (`src/cmux/preview/appearance.ts`), and a file that isn't valid JSON stops the run before anything is written. `png.ts` and `window.ts` are copies of cmux-custom-manager's `preview/`, kept in step by hand.

**cmux 2.0 has no classic custom sidebars.** It maps `sidebars/<name>.js` to a `customize/main.js` that only redraws hover cards and row badges, and moves the rest to a draft extensions platform. So the pack runs on 0.65.2 up to 2.0: `MIN_CMUX` and `CMUX_BEFORE` in `src/cmux/app.ts`, copied into the installer as `AL_MIN_CMUX` and `AL_CMUX_BEFORE` (a test keeps them equal).

What cmux allows, probed on 0.65.2:

- **The sidebar can't read files or reach the network.** It sees only cmux's own data plus what the plugin writes into its JS file. With no state or push API, every rewrite reloads it from scratch, so `lifecycle.ts` writes only when the data changed, never on a timer.
- **No `LazyVStack`.** It becomes a native node that captures the scroll wheel over its own area. Long lists stay `VStack`, with less drawn per row.
- **Typing into a terminal concatenates onto a half-typed draft,** and a sidebar can't read a call's answer. That's why the buttons type only into the console, a tab nobody drafts in, and learn the outcome from the activity file at the next redraw.- **Project actions** (`.cmux/cmux.json`) are one action per button. The documented `text` action is refused by the app, even though `cmux config validate` passes it.
- **cmux's browser shows a `file://` link to `.md` as raw text** and can't `fetch` local files. Rendered markdown needs `markdown.open` from the sidebar.
- **Probe cmux from a terminal inside cmux.** A sandboxed shell can be refused the socket (EPERM), while `cmux help` works there because it never connects, so a passing `help` proves nothing.

## PR conventions

- Keep changes focused. One concept per PR.
- Update README if you change skill counts, tool counts, or external-facing flows.
- No new dependencies without justification.
- Run `bun run typecheck` and verify the MCP server still boots before opening.
- **No real names in shipped files.** Skills, templates, hooks, docs, tests, and the CHANGELOG use fictitious placeholders (`acme`, `Ada`), never a real client, employer, operator, or sibling project, and never at write time on the promise of a later sweep.
- **Product docs are host-neutral.** Anything describing agentlayer (docs, README, wizard copy) names skills bare, says "your host" for the CLI, and puts host-specific commands in per-host tabs, so a new host is a tab and a page, not a rewrite.
- **Generated HTML pages share their chrome.** The Auto / Light / Dark switch (`src/shared/theme.ts`) and, on any page that draws Mermaid into `.diagram` boxes, the expand-and-zoom viewer (`src/shared/diagram-viewer.ts`) are blocks carried verbatim in each template's `<head>`. A new template that draws diagrams joins `DIAGRAM_TEMPLATES` and runs `bun src/shared/diagram-viewer.ts sync`; the block's test fails until it does.
- **Frontmatter the plugin writes is flat:** scalars and lists of scalars only, since Obsidian shows anything nested as raw JSON. `report_write` rejects a nested `extra` value and the knowledge lint flags one; structured data goes in the body.
- **Frontmatter keys come from the host's docs.** Don't invent keys; `src/contracts/skills.test.ts` parses every `SKILL.md`, holds the description to 1,024 characters, and resolves relative links.
- **Invocability:** see *Adding a new skill* above; `src/contracts/skills.test.ts` holds the slash-only set to `discuss`, `init`, `proposals`, `release` and `rename-agent`.

## License

By contributing you agree your work is licensed under [Apache 2.0](./LICENSE).
