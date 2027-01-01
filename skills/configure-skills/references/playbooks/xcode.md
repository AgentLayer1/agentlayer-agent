# Xcode pack

## Set up

**macOS with Xcode 27 or later.** Gives the agent the ability to build, test, run, screenshot and debug Apple apps and Swift packages through **Apple's own Xcode MCP server**, running headless so no Xcode window is needed. Earlier Xcode versions ship only a bridge into a live Xcode process; the pack does not support them. Unlike the other packs this one is not about an API key: it is about reaching a toolchain the shell sandbox blocks. No credential is involved, so nothing here touches `.state/secrets/.env`.

**Why an MCP server and not the shell.** The Claude Code seatbelt blocks `xcrun`'s cache in `/var/folders`, CoreSimulator's XPC connection, and SwiftPM's nested sandbox, so `xcodebuild`, `swift build`, `swift test` and `simctl` all fail inside it. MCP servers run outside that sandbox. Codex's Seatbelt fails identically ([openai/codex#4987](https://github.com/openai/codex/issues/4987)), which makes "Apple tooling goes through MCP, never the shell" an architectural rule rather than a Claude Code workaround. Same principle as `setup_worktree` and the `github_*` family.

**(1) Preflight.** Probe before writing anything — an unusable pack that configures cleanly and then throws is the failure mode this avoids:

```bash
[ "$(uname -s)" = "Darwin" ] || echo "NOT_MACOS"
XCODE_LINE=$(xcodebuild -version 2>/dev/null | head -1)      # e.g. "Xcode 27.0"
[ -n "$XCODE_LINE" ] || echo "NO_XCODEBUILD"
XCODE_VERSION="${XCODE_LINE#Xcode }"                          # e.g. "27.0" — what .xcode-version holds
echo "XCODE_VERSION=$XCODE_VERSION"                             # printed on purpose: step 8 reads it from this output
xcrun -f mcp-server >/dev/null 2>&1 || echo "NEEDS_XCODE_27"    # the headless server only ships in 27+
```

(Test the captured string, not the pipeline: `xcodebuild … | head -1 || echo` would test `head`, which exits 0 on empty input, so the probe could never fire. A Command Line Tools-only Mac fails `xcodebuild -version` too, so no separate `xcode-select` probe is needed.)

- `NOT_MACOS` → stop. Say the pack is macOS-only (there is no Apple toolchain on Linux, WSL2 or Windows) and return to Step 1.
- `NO_XCODEBUILD` → stop. Full Xcode is required (the Command Line Tools alone do not ship the MCP binaries). Point at the Mac App Store or [developer.apple.com/xcode](https://developer.apple.com/xcode/).
- `NEEDS_XCODE_27` → stop. Report the version found and say the pack needs Xcode 27 or later; there is no degraded mode.

**(2) Register the server** in `$MCP_FILE` (`<HOME>/.mcp.json`, not `.claude/mcp.json`). Merge into any existing `mcpServers` object without clobbering; create `{"mcpServers": {}}` if the file is absent:

```json
"xcode": {
  "command": "xcrun",
  "args": ["mcpbridge"]
}
```

`mcpbridge` is the stdio transport; it routes to the headless `mcp-server` once that is enabled in step 6. There is no separate registration for headless.

Then parse-check the result — a silent parser fakes green:

```bash
bun -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log("OK")' "$MCP_FILE"
```

**(3) Grant the MCP tool permissions** via §E, using the plain `mcp__xcode__<tool>` form (a server registered in `<HOME>/.mcp.json` gets no plugin namespace prefix).

Three entries, not a tool-by-tool list:

```jsonc
// permissions.allow
"mcp__xcode__*"
"mcp__xcode__DocumentationSearch"

// permissions.ask
"mcp__xcode__InvokeDebuggerCommand"
```

**Why a glob is correct here**, against this plugin's usual read-only-by-default instinct:

- **The syntax supports it.** Allow rules accept a tool-name glob after a literal `mcp__<server>__` prefix, with the server segment glob-free. `mcp__xcode__*` matches every tool from the `xcode` server. (An unanchored glob like `"*"` or `"mcp__*"` is skipped with a warning in an allow list, and a `mcp__` rule containing parentheses is skipped entirely, so no parameter-scoped form is available.)
- **Gating the project-surgery tools would buy nothing and cost something real.** `XcodeWrite`, `XcodeRM`, `XcodeNewTarget`, `UpdateTargetBuildSetting`, `AddEntitlement` and the rest only reach files the agent can already read and write with `Edit`/`Write`, because the code root is in `additionalDirectories` and the sandbox write grant. Prompting on them removes no capability. It does something worse: it makes the *safe* path (a structured tool call that keeps the project file consistent) prompt while the *dangerous* path (hand-editing a several-hundred-KB project file with `Edit`) stays silent, which is the exact inversion `xcode-project.md` tells the agent to avoid. A permission rule that pushes an agent toward the worse tool is worse than no rule.
- **It does not drift.** Apple ships tools with each Xcode release. An enumerated list silently goes stale: new routine tools start prompting, and the operator has no signal why.

**The one exception is the tool that adds capability the agent does not otherwise have.** `InvokeDebuggerCommand` drives LLDB, which can attach to a running process, read and write its memory, and run shell commands and Python directly (`platform shell`, `script`), outside the Bash seatbelt with nothing written to the repo. It is rare in the build-test-run loop, so the prompt costs little. An `ask` rule prompts even when a broader allow rule also matches (precedence is deny → ask → allow, and specificity does not reorder it), so it holds against the glob.

`RunCodeSnippet` stays under the glob by the same argument as the project-surgery tools. It runs model-written Swift outside the seatbelt, but so do `RunSomeTests` and `RunProject` on Swift the agent can already write into the code root. Gating it removes no capability, and it is the tool for checking a value while debugging logic, so a prompt there fires often and pushes the agent toward throwaway test files in the repo.

The bare server form `mcp__xcode` grants exactly the same set and behaves identically against the `ask` rule. Prefer the glob purely for legibility: it shares a namespace shape with the `ask` entries beside it, so a reader scanning `permissions.allow` sees at a glance that the pack's rules are all about one server.

`DocumentationSearch` is also named on its own. It only reads Apple's documentation, and it is the call an agent makes most while planning, so it keeps its grant if the operator narrows the glob.

**(4) Grant the Bash patterns** via §E. Add to `permissions.allow`:

- `Bash(xcodebuild *)`
- `Bash(xcrun simctl *)`
- `Bash(xcrun xctrace *)` — Instruments from the command line, for Apple's `xctrace` skill (profiling, hangs, memory).
- `Bash(xcrun xcodeproj *)` — Xcode 27.3's project-file tool: read and edit targets, build settings, groups and package links in either project format, instead of hand-editing the file.
- `Bash(xcrun mcp-server status)`

And to `permissions.ask`, so each one waits for the operator:

- `Bash(xcrun simctl delete *)` · `Bash(xcrun simctl erase *)` · `Bash(xcrun simctl runtime delete *)` — destroy simulator state, its installed apps, or a whole runtime, which strands every device on it as "Unavailable" until `xcrun simctl delete unavailable` clears them. The runtime rule is its own entry because `xcrun simctl delete *` does not match a command whose next word is `runtime`, while the `xcrun simctl *` allow does.
- `Bash(xcodebuild *-exportArchive*)` · `Bash(xcrun altool *)` · `Bash(xcrun notarytool *)` — these are the upload path. **An App Store or TestFlight submission can never happen without the operator's tap**, which is the whole point of the pair: `xcodebuild archive` is routine, everything that leaves the machine is gated.

`ask` rules are evaluated before `allow` rules (specificity does not reorder them), which is what makes the `xcodebuild *` allow safe to pair with the `-exportArchive` ask.

**(5) The sandbox exclusion — an operator step, by necessity.**

`permissions.allow` only silences the confirm prompt; it does not take a command out of the OS sandbox. Without an exclusion, an allowed `xcodebuild` still dies on the seatbelt. The entry that fixes it:

```json
"sandbox": {
  "excludedCommands": ["xcrun simctl *", "xcodebuild *", "xcrun xctrace *", "xcrun xcodeproj *"]
}
```

`simctl` needs it to reach CoreSimulatorService over XPC and write its log under `~/Library/Logs/CoreSimulator`; `xcodebuild` needs it for the keychain (distribution certificate) and DerivedData; `xctrace` needs it for Instruments' analysis cache under `/var/folders/…/C/com.apple.dt.InstrumentsCLI` (sandboxed, `xctrace version` answers but `xctrace list devices` and every recording abort with "Cannot create temporary directory for Instruments Analysis Core"); `xcodeproj` reads in the sandbox but every write fails, even to a project in the temp folder ("You don't have permission to save the file"). Nothing else leaves the sandbox — this is a per-command exclusion, not a sandbox disable.

**The agent does not write this line.** An agent widening its own sandbox reads as self-modification, and the auto-mode classifier refuses it (observed 2026-09-18, and correctly). So generate the paste-ready block and hand it over, following the `automode-block.ts` precedent — an operator instruction is a generated artifact, never a description:

1. Read `$PROJECT_SETTINGS` and `$SETTINGS_FILE`, the home's own two files; what the user-global settings hold never stands in for them. If neither enables the sandbox, say so and stop here: the exclusion is unnecessary, and no file is written.
2. `excludedCommands` merges across the two, so union their arrays and compute only the *missing* entries. If all four patterns are already present, skip the rest of this step and say so.
3. Write `<HOME>/.state/updates/xcode-sandbox.md` containing the exact JSON to merge, the file path to merge it into, and one line on what each pattern buys.
4. Quote that file verbatim in the summary (step 10). Do not paraphrase it.

**(6) Surface the one-time headless setup.** Sudo-gated, so it is the operator's to run. Print verbatim:

```sh
sudo xcrun mcp-server enable
sudo xcrun mcp-server allow-folder <CODE_ROOT> --always
xcrun mcp-server status            # prints the pending agent id on first connect
sudo xcrun mcp-server approve <id>
```

Use the resolved `AGENT_CODE_PATH` / `AGENT_GIT_REPOS` root for `<CODE_ROOT>`, and say that `allow-folder` can be repeated for each tree that holds Apple projects. Two notes worth stating once:

- **Apple approves each agent individually.** A home that also runs Codex queues a second id on that harness's first connect, cleared the same way. `xcrun mcp-server status` lists both.
- Until the chain completes, `/mcp` shows `xcode` failing and calls return "not approved" or a `-32001` timeout. That is the missing step, not a broken pack.

Then the export of **Apple's skills**, also the operator's, because it talks to a running Xcode over XPC, which the sandbox blocks. With Xcode open:

```sh
xcrun agent plugin path --plugin-format claude
```

It materializes Xcode's own agent plugin, `xcode-integration`, at `~/Library/Developer/Xcode/CodingAssistant/ExportedPlugins/<build>/claude/` and prints that path. The skills inside (SwiftUI, App Intents, app resizability, translation with per-language style guides, device interaction, `xctrace`, test modernization, accessibility audits, build-setting hardening) are written by Apple's framework teams, and the Xcode tools' own descriptions tell the agent to load them. `xcode.md` routes the agent to read them as files from that folder. **Do not load the folder as a plugin** (`--plugin-dir` or a directory marketplace): its `.mcp.json` registers a second `xcode` server under the plugin's namespace, which `mcp__xcode__*` does not cover, so every Xcode tool would exist twice and the copy would prompt. Don't use `xcrun mcpbridge run-agent claude` either: it launches Xcode's own copy of Claude Code with its own config directory, so the home's settings, plugins and launcher never load. The folder is per Xcode build, so each Xcode update needs this command run again; until then the agent finds no folder and says so.

**(7) Seed the coding rules.** Copy the pack's two rules into the home if absent, preservation-aware (the same shape as init's rule seeding):

```bash
mkdir -p "$HOME_DIR/.claude/rules"
for name in xcode xcode-project; do
  src="<plugin root>/templates/rules/$name.md"
  dest="$HOME_DIR/.claude/rules/$name.md"
  if [ -f "$dest" ]; then echo "KEPT: $dest"; else cp "$src" "$dest" && echo "SEEDED: $dest"; fi
done
```

Never overwrite an existing rule — the operator may have edited it. Report kept vs seeded.

`xcode.md` deliberately carries **no `paths:` frontmatter**, so it loads unconditionally every session. That is not an oversight: Claude Code's path-scoped rules "trigger when Claude reads files matching the pattern, not on every tool use", so a rule globbed on `**/*.swift` would never fire on "build the iOS scheme" — the exact moment the toolchain routing has to be in context. It holds only what must be in context before any file is read: the toolchain routing, headless recovery and the ground rules. `xcode-project.md` is path-scoped to project files and Swift sources, and carries project surgery plus the reference material (previews and the iPhone Duo, the oldest-OS launch check, what to do after an Xcode update, Apple's own skills); `xcode.md` ends by naming it, since code reached only through the Xcode tools may never trigger a path rule.

**(8) Offer the repo scaffold.** `AskUserQuestion`:

> **Scaffold an agent manual for an Apple repo?**
> Drops a fill-in `AGENTS.md` (targets, schemes, versioning, dependency policy, the agent build loop, verification ladder, pitfalls) plus the one-line `.claude/CLAUDE.md` bridge and a `.xcode-version` pin. You fill the placeholders.
>
> - Yes — an app repo (`.xcodeproj` / `.xcworkspace`)
> - Yes — a Swift package (`Package.swift`)
> - Skip — I'll write the manual myself

On yes, ask for the repo path. If it sits outside the code root init granted, say so before writing anything: the agent can only edit there once the tree is in `permissions.additionalDirectories` and `sandbox.filesystem.allowWrite` (the same pair init writes for the code root), and the headless server needs its own `allow-folder` for it (step 6). Then:

- Copy `<plugin root>/templates/repo/AGENTS-apple-app.md` (or `AGENTS-apple-package.md`) to `<repo>/AGENTS.md`. **If `<repo>/AGENTS.md` already exists, never overwrite it** — write the scaffold to `<repo>/AGENTS.apple-scaffold.md` instead and tell the operator to merge the sections they want.
- Write `<repo>/.claude/CLAUDE.md` containing exactly `@../AGENTS.md`, unless it exists. If the repo already has a root `CLAUDE.md`, skip the bridge and say so: Claude Code would load both, and which file carries the repo's instructions is the operator's call.
- Write `<repo>/.xcode-version` containing the `XCODE_VERSION` value the preflight printed (the bare number, `27.0`, not the `Xcode 27.0` line), unless it exists. Shell state does not survive between Bash calls, so take it from that output rather than re-expanding `$XCODE_VERSION`.
- Say plainly that the scaffold is placeholders: an unfilled manual is worse than no manual, and the agent will read it as fact.

**(9) Codex, when the home runs it.** Skip entirely if `<HOME>/.codex/hooks.json` is absent: a home that never opted into Codex is not wired here. It loses nothing by the skip, because the generator reads the pack's registration from `$MCP_FILE` on every run, so a later Codex wiring (init Step 7c, or `$agentlayer:upgrade` from a Codex session) carries `xcode` across on its own.

- Run the `codex_setup` MCP tool. Nothing is hand-merged: the generator at `skills/init/scripts/codex-setup.ts` mirrors the `xcode` entry of `$MCP_FILE` into an `[mcp_servers.xcode]` table it owns (regenerated each run, the operator's own keys inside it kept), turns the ask patterns into `prefix_rule` entries in `.codex/rules/agentlayer.rules`, and derives `[permissions.agentlayer.workspace_roots]` from Claude's `permissions.additionalDirectories`. A hand edit to any of those is overwritten on the next run, so do not write them. The report's `profile.servers` lists the pack servers mirrored; expect `["xcode"]`.

  **Five of the six carry over, not all six.** The generator turns `Bash(<words> *)` into a prefix rule by stripping the trailing ` *` and then dropping anything that still contains a glob character (`askPrefixes` in `skills/init/scripts/codex-setup.ts`). So `xcrun simctl delete`, `xcrun simctl erase`, `xcrun simctl runtime delete`, `xcrun altool` and `xcrun notarytool` all become rules, but **`Bash(xcodebuild *-exportArchive*)` does not**: its wildcard is mid-pattern, and a Codex prefix rule matches leading argv words, which a flag in an arbitrary position is not. State this plainly in the summary rather than implying parity. In practice the gap is moot today: Codex's Seatbelt blocks `xcodebuild` outright ([openai/codex#4987](https://github.com/openai/codex/issues/4987)) and no per-command exclusion is wired on that host, so an export cannot run from Codex at all, and `altool`/`notarytool` are gated regardless. If Codex ever gains an exclusion, the export rule belongs in a *separate* `.rules` file in that directory (Codex loads every one), since the generated file is overwritten on each run.
- Note that Codex's non-interactive `codex exec` auto-cancels MCP calls, so headless Codex builds are not there yet; interactive `codex` sessions are fine.

**(10) Summary:**

```
✅ Xcode pack activated (macOS, Xcode <version>, headless).

MCP server registered:     xcode → xcrun mcpbridge  (in <HOME>/.mcp.json)
Tool permissions granted:  mcp__xcode__*  (the whole server), mcp__xcode__DocumentationSearch
Gated (ask):               InvokeDebuggerCommand  ← LLDB can shell out, outside the sandbox
Bash allowed:              xcodebuild *, xcrun simctl *, xcrun xctrace *, xcrun xcodeproj *, xcrun mcp-server status
Bash gated (ask):          simctl delete/erase/runtime delete, -exportArchive, altool, notarytool  ← uploads need your tap
Rules seeded:              .claude/rules/xcode.md (always on), xcode-project.md (path-scoped)
Repo scaffold:             <path written, or "skipped">
Codex:                     <codex_setup re-run: [mcp_servers.xcode] mirrored from .mcp.json, 5 of 6 ask
                           rules carry over (-exportArchive has no prefix-rule form), or "not wired here;
                           picked up when Codex is">

⚠️ Three steps are yours — I can't do any of them:

1. Sandbox exclusion (I'm not allowed to widen my own sandbox). Merge into
   <HOME>/.claude/settings.json — the exact block is in <HOME>/.state/updates/xcode-sandbox.md:

   "sandbox": { "excludedCommands": ["xcrun simctl *", "xcodebuild *", "xcrun xctrace *", "xcrun xcodeproj *"] }

2. Headless enablement (sudo):
   sudo xcrun mcp-server enable
   sudo xcrun mcp-server allow-folder <CODE_ROOT> --always
   xcrun mcp-server status          # note the pending agent id
   sudo xcrun mcp-server approve <id>

3. Apple's skills, with Xcode open (again after every Xcode update):
   xcrun agent plugin path --plugin-format claude

Then relaunch Claude Code and check /mcp — `xcode` should be connected.
```

**The Xcode pack ships no skills at all.** It is an integration pack: an MCP registration, a permission posture, a sandbox note the operator applies, two coding rules, and two repo scaffolds. Deep Apple guidance (concurrency, Swift Testing, WidgetKit, App Intents, SwiftData, SwiftUI performance) lives in separately-authored MIT skills, listed at the end of the Swift rule, that the operator adds per repo, not in this plugin — bundling them would bloat skill routing for every home, and a third-party skill is prompt content that deserves a read-before-install decision each time.

## Remove

- Remove the `xcode` entry from `$MCP_FILE` `mcpServers` (leave every other server alone), then parse-check the result. If `<HOME>/.codex/hooks.json` exists, run the `codex_setup` MCP tool afterwards: it regenerates `[mcp_servers.xcode]` from `$MCP_FILE`, so with the entry gone the table goes with it. Never hand-edit that table.
- Revoke `mcp__xcode__*` and `mcp__xcode__DocumentationSearch` from `permissions.allow` (§E remove helper), plus `Bash(xcodebuild *)`, `Bash(xcrun simctl *)`, `Bash(xcrun xctrace *)`, `Bash(xcrun xcodeproj *)` and `Bash(xcrun mcp-server status)`.
- **Leave every `permissions.ask` entry in place** — the `mcp__xcode__` one and the six Bash ones. They gate arbitrary code execution, simulator destruction and the upload path; keeping them costs nothing once the server is gone, and removing them is the one change here that *widens* what can happen silently. Say so rather than asking.
- `AskUserQuestion`: "Also delete the seeded rules `.claude/rules/xcode.md` and `xcode-project.md`?" (Yes/No). Default to keeping them — they're instruction-only and harmless without the server, and the operator may have edited them.
- Tell the operator the two steps they own are also theirs to undo, and that neither is done for them: remove `"xcrun simctl *"`, `"xcodebuild *"`, `"xcrun xctrace *"` and `"xcrun xcodeproj *"` from `sandbox.excludedCommands` in `.claude/settings.json`, and, to revoke this harness's access to the headless server, `sudo xcrun mcp-server deny <id>` with the agent id that `xcrun mcp-server status` lists (Claude Code and Codex are separate ids). `sudo xcrun mcp-server disable` is the wider switch: it turns headless mode off for every agent on the box, not just this home.
