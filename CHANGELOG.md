# Changelog

All notable changes to **agentlayer** are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and the project aims to follow
[Semantic Versioning](https://semver.org/).

This plugin was `agent-kevin` before 1.0, and its last release is 0.9.5. Those releases are in the
[agent-kevin CHANGELOG at v0.9.5](https://github.com/AgentLayer1/agent-kevin/blob/v0.9.5/CHANGELOG.md);
a home moves from it with that plugin's `/agent-kevin:move`, not with an upgrade.

The version that matters is the one in `.claude-plugin/plugin.json`. `/plugin update`
pulls new plugin **code**; it does not touch a consumer's HOME files (`AGENTS.md`,
`SOUL.md`, settings, rules, …) or run `bun install`. The **Upgrade** block in each
release below is the machine-actionable contract that `/agentlayer:upgrade` reads
to reconcile a HOME after a code update. Producers write these with
`/agentlayer:release`.

## Upgrade-block format

Each release carries an `### Upgrade` section. Every actionable line is a single
backticked tag plus a human note:

```
- `<kind>: <severity>` — <note>
```

- **kind** — `deps` · `settings` · `template/<file>` · `file` · `script` · `skill` · `manual`
- **severity** — `required` (deps/script) · `mandatory` (auto-applied) · `optional`
  (the upgrade asks first, with a diff) · `additive` (copy if absent) · `none`

A `script: <severity>` line means the release ships a one-time migration at
`skills/upgrade/scripts/<version>.ts` (named for this release). `/agentlayer:upgrade`
runs it via the `run_upgrade` MCP tool — outside the Bash sandbox, so it can
touch deny-gated paths. The script is self-contained, idempotent, and prints a JSON
report; it carries no permanent footprint in the server and may be pruned once the
minimum supported baseline passes it (a `script:` whose file is absent is treated as
already-applied). Use it for heavy data moves; use `manual` for steps a human must do
by hand.

A `skill: required` line names a plugin skill the upgrade runs once the home is migrated and
before its report, for work that needs the operator in the room, such as a self-review
that clears what the release stops writing. When the upgrade must end with a restart, it names
the skill to run right after the restart, before a sync.

A code-only release writes a single line: `None — code-only, no bun install or HOME changes.`

`/agentlayer:upgrade` collects every Upgrade block from a HOME's recorded baseline
(`<HOME>/.state/version.json`) up to the installed version, coalesces them, backs up
touched files to `.state/updates/`, auto-applies the mandatory/additive/deps actions,
and prompts per optional one. The new template files are the source of truth for
*content*; these tags only say *which* files changed and *how aggressively* to apply.

<!-- Add new releases below this line, newest first. -->

## [1.8.2] - 2027-01-02

An agent can run in Codex alone, its heartbeat included, with no Claude Code on the computer. A card can ask
you a question and take the answer in the inbox. Knowledge, projects and reports always sit in the home.

### Added
- The heartbeat runs on Codex too, every job of it, on your ChatGPT plan: `heartbeat run --engine=codex` in a
  terminal, or **Codex** under **Run with** in a new enough Oppi for Mac. Each job is a turn of its own, held to
  the same rules as on Claude Code. Web news and the web scout need a search key there, and a job that uses
  another MCP server's tools doesn't run.
- The setup guide needs only one of Claude Code and Codex, and asks which runs the agent (`--host`, or `-App`
  on Windows). On Codex, `setup_answers` shows your first answers and saves them on one yes. The Codex steps on
  Windows haven't been run on a Windows computer yet.
- `hosts use <claude|codex>` chooses which one opens the sessions you start from the inbox. Unset, it stays
  Claude Code.
- A card can ask a question, with two or three answers and the one its job would pick. Press one, or answer in
  your own words: the answer is noted on the card's task, and can close the task, ask again on a later day, or
  open a session. Every job that posts cards reads the last three days' answers. `messages answer` does it from
  a terminal.
- `loose-ends`, a check that ships off: a closed Claude Code session that ended on a question three hours ago
  or more gets a card, and your answer opens that session again. One that may still be open gets none.
- `delegation`, a check that ships on: when you take one job's advice five times running, it offers a rule that
  would stop the job asking. The rule is written only after you've seen it and said yes.
- `extensions/delegation.md` says what the heartbeat's jobs may do without you, what they ask first, and what
  is only yours. Until you write one, the plugin's own rules stand in. No job can write it.
- The sidebar's inbox has a second view, which stacks cards by the kind of job that made them, and a stack can
  start as one queue in one session. A card that holds a draft shows its text, with Copy.
- The sidebar's work card opens on what is underway: each active thread and its next step.
- The evening wrap names what the jobs did without being asked.
- With a new enough Oppi for Mac, one tab gathers every agent's inbox and most pressing tasks.
- `task archive` files every finished task away.

### Changed
- On Codex, its own reviewer answers its prompts, as auto mode does in Claude Code, where every build, test and
  install used to ask you. The agent's sensitive tools (changing the home's settings, opening a pull request,
  sending an API request, importing a bundle) still ask you each time. A push or a release from the shell goes to
  the reviewer, told to refuse unless you asked for it. An upgrade moves the setting once; to answer everything
  yourself, set `approvals_reviewer = "user"` in the home's `.codex/config.toml`, and later upgrades keep it.
- Codex opens full screen in a home, so you can click in the prompt, and a selection is copied as you let go. An
  upgrade moves the setting once; to go back to your terminal's own scrolling, set `alternate_screen = "never"`
  under `[tui]` in the home's `.codex/config.toml`, and later upgrades keep it.
- On Codex on a Mac, a block on a wildcard name such as `*.pem` covers its usual names everywhere and every name
  at the top of a work folder. A key or `.env` file with an unusual name deeper in a repo can be read by a shell
  command there. Before, those blocks made Codex refuse to delete or rename almost any folder. A `secrets/`
  folder is still blocked whole.
- On Codex, the agent's server refuses a tool the home denies, and setup names a deny on another MCP server's
  tool that Codex can't hold.
- A Codex install from the marketplace runs from a fixed copy of the plugin,
  `~/.local/state/agentlayer/plugin/`, which only an upgrade changes. Codex updates the plugin by itself and
  deletes the old folder, which cut homes off in the middle of a session. The banner says when Codex has fetched
  a newer version.
- Codex and Antigravity get the home's `.claude/rules/` at session start: the ones for every file in full, the
  others by name.
- Skills are named `$agentlayer:<name>` on Codex everywhere, the only form it starts.
- The heartbeat's brain refresh has no shell any more and can't reach your code folders, nor write the home's
  `extensions/`. It no longer updates your checkouts; a sync still does.
- A job whose session would begin by asking you something is told to ask it on the card instead.
- `prep` does the small work first. It used to draft for the morning brief's picks; now it also takes the cards
  waiting in the inbox, one at a time and four a day at most, and can look things up: your shared calendar,
  Search Console where it's set up, and the web. A card that would have offered the work arrives with it done.
- A heartbeat job's web search is refused when it carries an email address or the name of one of your private
  folders, as the web scout's already was. Only its instructions kept those out before. It can't tell a figure, or
  a name it has never seen.
- Setting up with a repository straight in your user folder, or beside the home, lets the agent write that
  repository alone, not the folder around it.
- A heartbeat's `web_search` on Codex uses a SerpAPI key when there is no Perplexity one.
- The manual is 28,924 bytes, down from 28,956.

### Fixed
- Finances: a bank's own CSV export could read a card's charges as income, and `5.00DR` as money in. A proven
  statement now replaces every export it covers, and no line outside its dates, so no month counts twice or goes
  missing. A date with a longer year than its format is refused.
- Two captures with one title in the same minute, or a file dropped again under an old name, no longer replace
  the first. Pruning old notes takes only dated Markdown files.
- The shell guard and the home's denied commands missed what followed a quoted `<<EOF` or a `1<<20`, and a
  wrapper such as `sudo` behind another command.
- A heartbeat job's git, which may only read, could write a file through an option in braces, or run a program
  from a repository the job had made itself.
- `database_query` could leave its read-only transaction with a `COMMIT;` in front. Dropping a fork no longer
  removes a `DATABASE_URL` you set yourself.
- `curl_run` could show a `-u` pair in base64, and `web_read` took a Tailscale address for a public one.
- A check that later passed on the same commit still read as failing, and a failed job could hide behind a
  passing one.
- Long Slack threads lost their newest replies, and a search meant to leave out direct messages returned them.
- "Yesterday" was wrong around a clock change, and the goals reminder read the computer's day, not the agent's.
- `video_frames` failed on current ffmpeg.
- A project's first task could take another project's prefix.
- Running `init` again in a project's folder dropped the project's own `AGENTS.md` text.
- A note typed to `/capture` or `/lesson` that began with `--title=` was lost.
- History import left out worktrees kept away from their repository. The next import brings them once.
- A run's card could name a report that isn't there.
- The Windows setup guide dropped the packs given with `-Packs`.
- With the heartbeat switched off, a sync still left the morning brief, the evening wrap and the goals reminders to
  it, so nobody wrote them. The sync takes them back while it is off.
- On Codex, a command the home asks about or denies could slip past its rule when it was written another way, such
  as `git -C <repo> push`, or a push inside brackets or with a variable. The shell guard now refuses a denied
  command written in any of those ways, and has the agent write an asked one so the rule sees it.
- An upgrade from a clone, in a home with no GitHub token, asked to run a `git pull` that the sandbox then
  stopped. The plugin fetches its own public repo without a token now, and asks nothing.
- An upgrade could leave an old line of the plugin's in a wiki article beside its correction. It now offers to
  replace the line when you never changed it.
- After an upgrade, the prompt box still suggested the upgrade. It suggests the sync the report asks for.
- The session banner and the dashboard showed the plugin's new version beside the agent's name before the home was
  upgraded to it. They show the version the home is on.

### Removed
- `AGENT_KNOWLEDGE`, `AGENT_PROJECTS` and `AGENT_REPORTS`. The three folders always sit in the home, and
  `AGENT_HOME` still says where the home is.
- The note with settings to paste into your own Codex config. The home holds them all; for the agent's status
  line, pick AgentLayer in `/statusline`.

### Upgrade
- `script: required` — run skills/upgrade/scripts/1.8.2.ts. It does something only in a home that keeps
  `knowledge/`, `projects/` or `reports/` elsewhere: it copies them in, keeps both files where two differ, and
  leaves the old folder for you to delete. In a Codex session, look in the operator's shell profile for
  `AGENT_KNOWLEDGE`, `AGENT_PROJECTS` and `AGENT_REPORTS` before running it: Codex doesn't pass them to the
  script, which would then copy nothing and still report success. Put each one you find in `env` in the home's
  `.claude/settings.local.json`, and the script copies the folder in and takes the line out again.
- `template/AGENTS.md: mandatory` — the home's folders are named directly; Knowledge Structure adds
  `extensions/delegation.md`; the lines on recent git activity are corrected.
- `template/CLAUDE.md: mandatory` — the bridge imports the home's own `knowledge/` and `projects/`. Nothing
  changes in a home that kept them there.
- `template/knowledge/concepts/karpathy-wiki.md: optional` — the compile runs in your own session.
- `template/knowledge/concepts/self-evolution-loop.md: optional` — an approved change is applied in the session,
  and the next sync saves it.
- `manual: optional` — only if you run a heartbeat: it keeps the version it started with. In Oppi for Mac,
  press Restart under Settings → Heartbeat; in a tab, restart the session there and run `/heartbeat`.
- `manual: optional` — only if you built Oppi for Mac from source: pull it and run its `Scripts/install.sh`
  again. An older one still works, without Codex, the tab for every agent, or opening a session again on an
  answer.
- `manual: optional` — Codex only, installed from the marketplace: the first upgrade gives you one line to run
  in your own terminal. Then start Codex again from the home and run the upgrade once more.
- `manual: optional` — Codex only: when the upgrade says the hooks changed, run `/hooks` in your next Codex
  session and trust them; until then Codex runs none of them. Then restart your open Codex sessions.
- `manual: optional` — Codex only: keep any key or `.env` file with an unusual name in a `secrets/` folder,
  which stays blocked whole.
- `manual: optional` — only if you run a heartbeat: `prep`, on from the start, now works up to four times a day
  and searches the web. To stop it, say "pause prep".
- `manual: optional` — only if a job of your own searches for a name that is also one of your folders, such as a
  ranking check: add that name under `## Names` in `knowledge/public.md`, or its search is refused.
- `manual: optional` — only if a job of your own writes drafts for its cards, such as a copy of `prep`: have it
  end each draft with the line `<!-- notes -->`, its own notes under that. Without the line, the card links the
  draft and doesn't show its text.

## [1.8.1] - 2026-12-31

Notifications that say more and get through when they matter, no brief that comes too late to use, and
upgrades that offer to clear what earlier releases left behind.

### Added
- An upgrade lists what earlier releases left in the home's `.state/`: files nothing reads any more, and
  backups of the home's own files past the newest ten. It deletes them only on your yes.
- A job can say how late a missed time may still run, with `catch-up` (like `10h`). The morning brief is let
  go 11 hours after its time and the evening wrap after 8, so a heartbeat turned on late at night no longer
  writes that morning's brief.

### Changed
- The morning brief's notification is your first pick, and the evening wrap's is tomorrow's first move.
- The ten notifications a day now limit only new cards and proposals. A briefing, a question or a failure
  always gets through and takes no place among them. A job that keeps failing gets through once a day, and
  its later failures count toward the ten.
- `agent --codex` starts Codex on the agent's own account without its shared background server, by passing
  `--no-daemon`, so Codex no longer warns about it at every start. Codex stops when its terminal closes,
  unless the terminal keeps sessions running.
- The setup guide and the upgrade notice any older copy of the `agent` command in your shell profile, and
  give the line that replaces it. An upgrade with nothing new to apply checks too.
- Setting up an account for an agent keeps its copy of your shell profile with the home's other backups, in
  `.state/updates/`. An upgrade never offers to delete those copies.
- An upgrade ends on its own summary, with the steps left for you, and no longer runs a sync, whose output
  could hide it. Run `/agentlayer:sync` when it suits you; the banner and the heartbeat still remind you.

### Fixed
- A push to a pull request no longer announces its card again. A comment or a new request for a review since
  still does.
- A pull request's card put off with Later stays put off through a push.
- A job whose shell command is refused for a backslash, `$` or backtick inside double quotes is told to use
  single quotes, in the refusal and in its brief. What is refused hasn't changed.

### Upgrade
- `manual: optional` — only if you run a heartbeat: it keeps the version it started with. In Oppi for Mac,
  press Restart under Settings → Heartbeat; in a tab, restart the session there and run `/heartbeat`.
- `manual: optional` — only if your shell profile has an `agent` command from before this release. The
  upgrade checks, and gives you one line that replaces it. On Windows, paste the plugin's
  `templates/shell/agent.ps1` over the old `function agent` by hand. Then open a new terminal.
- `manual: optional` — only if a job of your own replaces the morning brief or the evening wrap: it takes
  neither the time limit nor the new notification. Tell your agent "About the `<name>` responsibility: set
  `catch-up` to `11h` (`8h` for the wrap), and end its instructions as the plugin's own job does."

## [1.8.0] - 2026-12-27

Oppi for Mac, a menu bar app for all your agents, takes over from the sidebar in cmux. An agent can know
the calendar you share with it, and run Codex on an account of its own.

### Added
- Oppi for Mac, a free, open-source menu bar app (macOS 26 or later), works with this version. It shows
  every agent's inbox, jobs, tasks and reports, runs their heartbeats out of sight, sends their
  notifications, and opens sessions in Rex or cmux. It's optional: say "install the Mac app" for the
  download and the first steps.
- An agent can know what you have on. Tick calendars for it in Oppi for Mac, and it gets their titles,
  times and calendar names for the next 30 days: seven days at the start of each session, the rest
  through a read-only `calendar` tool. The morning brief fits its picks to the day, the evening wrap
  names tomorrow's first event, and a full sync names overlaps and tasks due on a full day. What it
  reads goes to your model provider.
- An agent can run Codex on its own ChatGPT account. The Codex account pack sets it up, `agent --codex`
  starts it, and the sign-in and sessions stay outside the home. Your own Codex settings apply there too.
  The Windows steps haven't been run on a Windows computer yet.
- `agent --agy` starts Antigravity, on the computer's one sign-in.
- `heartbeat tick --checks` runs a heartbeat with no model: checks still run, work that needs a model is
  passed over, and every screen says which jobs need Claude. `heartbeat off` says the ticks stopped on
  purpose.
- A job that leaves new cards in the inbox sends one notification naming them, within the ten a day. The
  weekly goals, monthly goals and self-review reminders, silent until now, do too.

### Changed
- The plugin's own writes and deletes follow a link in the home only to the home itself or a folder you
  opened to the agent, and never into a hidden folder or a plugin's. Your linked Claude settings files
  and secrets folder still work. A session start names a main folder of the home it can't save to, and a
  write that meets a link deeper down says so itself.
- Tools that hand a file back (capture, the page tools, transcripts, video, seed bundles) follow the
  home's own `Read` rules in `permissions.deny`. On Codex and Antigravity, so do the files a session
  starts with.
- A flow in the home's own `extensions/flows/` runs through a new tool, `browser_home_flow`, which asks
  every time. Flows that come with a plugin still run through `browser_flows`, and get only the keys
  their own `.env.example` names.
- A job that is on can't list a tool the home asks you about each time, since nobody is there to answer.
  One that does doesn't load, and says which.
- The setup guide on a Mac asks where your sessions run, recommending Rex and then cmux, and points to
  Oppi for Mac.
- The sidebar page has a light mode that reads. Opened in a browser, its buttons copy the command.
- A folder clicked in Oppi for Mac's sidebar is shown in Finder.
- `MARKDOWN_URL` still opens notes in the app you name; HTML pages open in the browser, whatever it says.
- Setting up an account for an agent keeps its copy of your shell profile with the home's secrets, in
  `.state/secrets/`.
- The uninstall list has steps for Oppi for Mac: each agent's place in it, the calendar shared with that
  agent, and the app itself. It also has each agent's own Codex account, signed out before its folder goes.
- Finding a past session answers sooner when a word matches many notes.
- The manual is 28,956 bytes, down from 28,988.

### Fixed
- A conversation that couldn't be saved is now logged. One already waiting in the queue stays there while
  a link keeps it from being saved.
- The dashboard's changelog shows each change and upgrade step whole, not only its first line.
- A run whose job file broke while it ran still tells you what it needs, and a job whose file won't load
  shows in the sidebar.
- A Run now cut off before its card was posted is tried again.

### Removed
- The sidebar in cmux's Dock, `workstations sidebar install`, `workstations cmux settings`, the cmux pack
  and the setup guide's `--workstation`.
- Opening a session in a cmux tab from `/message` or the CLI, and cmux's own notifications. Oppi for Mac
  does both. Without it, Start prints the command to run, and the Mac shows the notification.
- Obsidian, from the setup guide, the templates and the dashboard.
- A job's `notify` key: every alert goes through Oppi for Mac, or the Mac's own notifications. An old
  file that has one still loads.

### Upgrade
- `settings: mandatory` — add `mcp__plugin_agentlayer_agent__browser_home_flow` to `permissions.ask`; the
  server refuses it in a home whose `permissions.ask` doesn't name it.
- `settings: mandatory` — add `mcp__plugin_agentlayer_agent__calendar` to `permissions.allow`.
- `settings: mandatory` — add `Read(~/.local/state/agentlayer/*.codex/auth.json)`,
  `Read(~/.local/state/agentlayer/*.codex/.credentials.json)` and
  `Edit(~/.local/state/agentlayer/*.codex/**)` to `permissions.deny`.
- `template/AGENTS.md: mandatory` — Context Loading: the date line adds the next seven days of a shared
  calendar. Task System, Conventions and Platform no longer mention Obsidian.
- `template/knowledge/concepts/karpathy-wiki.md: optional` — no longer names Obsidian among the editors.
- `template/knowledge/concepts/markdown-native-task-management.md: optional` — "Obsidian as UI" becomes
  "Where you see them": the sidebar page, the dashboard, any markdown editor.
- `manual: optional` — only if you run a heartbeat in a tab and keep it there: restart the session in
  that tab and run `/heartbeat`.
- `manual: optional` — only on a Mac with macOS 26 or later: to get Oppi for Mac, say "install the Mac
  app". To hand it a heartbeat that runs in a tab, turn the heartbeat on in the app, then type
  `/heartbeat off` in the tab. Close the tab once the app says it's running.
- `manual: optional` — only if your shell profile has an older `agent` command, which hands `--codex` and
  `--agy` to Claude Code, and that stops with "unknown option". The upgrade checks, and gives you one line
  that replaces it and keeps a copy of the file with the home's backups. On Windows, replace it by
  hand with the plugin's `templates/shell/agent.ps1`. Then open a new terminal.
- `manual: optional` — only if you used the sidebar in cmux: its buttons now only copy commands. Close
  each agent's Dock tab and delete its entry from `~/.config/cmux/dock.json`. Buttons and terminal
  settings you pasted into cmux or Ghostty keep working.
- `manual: optional` — only if a job shows "File won't load" over a tool your settings ask about: pause
  the job, take the tool out of its `tools` when the job is your own, or stop asking about the tool.
- `manual: optional` — only if a job of your own runs a flow from the home's `extensions/flows/`: it no
  longer can, since that flow now asks you each time. Run it from a session, or move the flow to a team
  plugin.
- `manual: optional` — only for a team plugin whose flow reads keys from the home's
  `extensions/flows/<flow>/.env`: name each key in the flow's own `.env.example`.
- `manual: optional` — only if a folder or file of the home is a link that leads out of it: nothing is
  saved through it now, unless you've already opened its folder to the agent. The next session start
  names a main folder this affects. Move the real one into the home, or list its folder under `sandbox.filesystem.allowWrite` in the home's
  `.claude/settings.json`.
- `manual: optional` — Codex only: when the upgrade says the hooks changed, run `/hooks` in your next
  Codex session and trust them; until then Codex runs none of them. Then restart your open Codex
  sessions.
- `manual: optional` — Antigravity only: paste what the note at
  `.state/updates/antigravity-user-config.md` still lists into the two user-level files it names.

## [1.7.0] - 2026-12-25

Moving in from Cursor, a heartbeat that says less and finishes more, SEO drafts in the `seo` skill, and
homes that hold every one of their own settings.

### Added
- Move-in reads Cursor's chats (Grok Build since 30 November 2026): the editor's database, the text
  copies of its agent chats, and Grok Build's own app and CLI stores, with rule files in
  `~/.cursor/rules` on offer beside the memory files. Copies of one chat are joined. Chats that name no
  folder, and stores that couldn't be opened, are reported. Cloud agents' chats and rules typed into
  Cursor's settings aren't on the computer, and move-in says so.
- The seo skill drafts the fixes: `improve <url>`, `write <topic>`, `review <draft or url>` and
  `ai <site>`, on every host and without keys. It never publishes. The audit flags pages ranking 8 to
  20, and `serpapi_search` names the pages an AI overview cites, or null when the response leaves them
  out.
- The inbox shows everything about the same task or pull request as one item. Start opens one session
  on all of it, Later and Dismiss fall on each, and `messages decide` takes several ids.
- `prep`, a job that ships on as a pilot: after each morning brief it writes drafts for up to two of the
  picks to `reports/drafts/`, each on a card that opens it. It has no shell, web or outside tools. It
  also follows a home's own copy of the brief, and never runs in a home with no morning brief on.
- A card whose task is finished can carry Close task, which closes it in one press, with no session, and
  notes on the task what showed it was done.
- `briefing_facts`, a read-only tool, gives a brief the Hijri date, each entity's tax, the tasks the last
  brief named that haven't changed, and the cards that left the inbox unanswered.
- A job can start when another ends (`on: [job:<name>:changed]`), a watch can end itself (`done:`), and
  three failed runs in a row pause a watch. A pilot with no review date gets a card two weeks in, asking
  whether to keep it.
- Research starts from the home's reports, brain, tasks and past sessions, and offers to use, refresh or
  redo a report that already answers the question. A refresh re-checks the old claims and opens with
  what changed.
- `run_upgrade` takes `baseline: true`, which writes whatever a home's own settings, status line and
  `.gitignore` lack. Init and every upgrade call it.

### Changed
- A home holds its whole settings baseline itself (blocked commands and files, the sandbox, models,
  privacy switches), where parts were left out when your own `~/.claude/settings.json` had them. Values
  you set in the home stay. The upgrade shows the changes first, names each one that overrides your own
  settings, and ends with one line that puts the old files back.
- New in that baseline: the 1M context window for Opus 5.6 and Fable 5.2, which the home's setting holds
  over `/autocompact`; Sonnet 5.6 behind the Haiku tier, in place of 5.5; high effort; full tool output
  (`verbose`); Opus in a home that names no model; and a block on reading `~/.netrc`.
- The diff of what a Bash command changed moved from the home, where Claude Code ignores it, to the
  auto-mode block you paste into your own settings. The upgrade shows the lines to copy until you set them.
- Init and the upgrade no longer edit your own Codex settings: the agent's status line, which Codex reads
  only from there, joins the note you paste from. One already on stays on.
- In a Codex home, the permission profile holds every read the home denies, since Codex never combines
  it with yours, and takes over your own blocks that lie outside the agent's folders. The home also sets
  its model's whole context window and keeps the terminal's scrollback. Codex is asked to accept the
  config before it is written.
- In a Codex home, shell commands reach only the sites the home allows, as under Claude Code, where they
  could reach any. Codex calls the proxy behind it experimental; its web search and MCP tools don't go
  through it. `hosts status` says whether the limit is on.
- The Antigravity note is built from the home's rules, and lists the files a wildcard rule matches today.
  It also turns the feedback survey off and sets the detail to high, unless you chose either.
- The morning brief opens with a card under 150 words: up to three picks and what else is due. An
  unattended brief answers with that card and links the full one. Both briefs leave out a task the last
  one named, until it changes, presses or blocks another.
- A card nobody answers in a week leaves the inbox, and the evening wrap names it. It can come back when
  its task changes or presses, or after two weeks. Cards that stay: one with a date, one whose task is
  overdue or due within a week, one put off with Later, a run's own, and a check's. A card whose task
  closed goes too.
- Notes go out once a day while none of the last ten was started; one Start brings back three.
- The `tasks` job may retire an older card that a newer one on the same task has overtaken, whoever
  posted it.
- Nothing starts until the Mac has been awake for two minutes, cards included, so keep a heartbeat's
  cron line at every minute.
- Backups of cmux's settings go in the home's `.state/updates/` with the rest, no longer beside your own
  files. Only the setup guide, which may run before there is a home, still copies beside them.
- The finances skill treats changed payment details as a warning to confirm, never an update.
- Claude Code 2.1.354 is the oldest version supported, which Opus 5.6 and Sonnet 5.6 need.
- Init stops when it is started in your user folder, whose `.claude` settings apply to every project.

### Fixed
- The evening wrap ran just after midnight: a late run spent the next day's only one. It runs in the
  evening again.
- A scheduled run lost while the Mac slept was gone for the day. It gets one more try, and a lost retry
  is reported.
- A scout that kept writing after "Sent 1 note" was recorded as having found nothing.
- Codex refused a home's whole config over a path written `./x`, or one blocked twice.
- An unreadable user-level Claude settings file refused every call in an Antigravity home. It now adds
  nothing and is named.
- Research's privacy check read long numbers inside a source's address as phone numbers, so claims went
  unchecked.
- A task whose project prefix holds a number (`hs2-001`) is recognised behind its card.

### Removed
- The third-party libraries pack. Libraries already installed keep working.
- `statusline --setting`, which nothing uses now that the baseline writes the entry.

### Upgrade
- `settings: mandatory` — add `mcp__plugin_agentlayer_agent__briefing_facts` to `permissions.allow`.
- `template/rules/swift.md: optional` — the further-reading note no longer points at the third-party
  libraries pack, which is gone.
- `manual: optional` — Claude Code older than 2.1.354 stops the upgrade: run `claude update`, relaunch,
  and run it again.
- `manual: optional` — only if you run a heartbeat: restart the session in its tab, run `/heartbeat`
  there, and reload any open sidebar. If only cron ticks it, keep the line at every minute: ticks more
  than 7 minutes apart now post nothing.
- `manual: optional` — at the heartbeat's first check after that, undated cards older than a week leave
  the inbox; the next evening wrap names them. Later gives one another week, and a due date within the
  week on its task keeps it. A job already on trial may announce one quiet run.
- `manual: optional` — only with the morning brief on: `prep` starts writing up to two drafts a morning.
  Pause it to stop them.
- `manual: optional` — only if a job of your own replaces the morning brief or the evening wrap: it keeps
  the tools it was written with, so it can't use this release's. Tell your agent "About the `<name>`
  responsibility: add `briefing_facts` to its tools, allow the `ls` and `grep` commands, and remove
  `runs-per-day` if it is 1."
- `manual: optional` — a longer context window can cost more. For a smaller one, set
  `modelSettings.<model>.autoCompactWindow` in the home's `.claude/settings.local.json`; in a Codex
  home, `model_context_window` and `model_auto_compact_token_limit` in `.codex/config.toml`.
- `manual: optional` — Codex only: a command there that needs a site the home doesn't allow now fails. Add
  the site to `sandbox.network.allowedDomains` in the home's `.claude/settings.json` and run the upgrade
  again. One that needs a service on this machine, such as a test database, wants `allowLocalBinding: true`
  beside that list. To lift the limit, set `network_proxy = false` under `[features]` in the home's
  `.codex/config.toml`.
- `manual: optional` — Codex only: when the upgrade says the hooks changed, run `/hooks` in your next
  Codex session and trust them; until then Codex runs none of them. Then restart your open Codex
  sessions.
- `manual: optional` — Antigravity only: paste what the note at
  `.state/updates/antigravity-user-config.md` still lists into the two user-level files it names.
- `manual: optional` — only if you installed `aaron-he-zhu/seo-geo-claude-skills` or
  `coreyhaines31/marketingskills` through configure-skills: they keep working, but their SEO skills
  overlap with `/seo`. Remove the ones you don't use with `bunx skills remove <name>`, run from the
  home's folder.

## [1.6.2] - 2026-12-23

A mock skill, the agent's status line in Codex, and a tighter start: the hooks and the tool server no
longer obey a `bunfig.toml` or `.env` file left in the home.

### Added
- The mock skill draws a screen as one clickable HTML page, to agree on before it's built. Every
  state opens from its own link, build notes sit on the pieces they describe, and a new round edits
  the same file. Mocks live in `reports/mocks/`, a report category of their own.
- Codex shows the agent's status line (0.178.0 or later). Codex ignores that choice in a home's
  config, so init and upgrade have Codex save it in your own, which shows the line in every Codex
  session on the machine. A choice you already made stays, `/statusline` changes it, and `footprint`
  lists it for removal.

### Changed
- In a Codex home, `.claude/`, `.mcp.json` and `bunfig.toml` are read-only to the agent, since the
  tool server and Codex read them outside the sandbox. The agent changes the first two through
  `wiring_write`, and Codex asks you before every call. A code repo's own copies stay writable.
- Antigravity's status line is one row, as in Codex, and both leave out a cost of zero.
- `github_review_draft` returns the summary it saved as `summaryToPaste`, since GitHub's review box
  can open without it. A reply to a review's main comment, which GitHub can't hold as a draft, is
  offered as a comment on your own PR and posted only on your yes.
- The SEO audit ends on the last day Search Console has data for, compares the weeks around a jump
  or drop that 28-day totals hide, and skips the title check on a page whose top query has fewer than
  3 clicks.
- The flywheel asks before it sends anything.
- The morning brief lists only the signals that clear its gate, usually none to two.
- The comment pass on a small diff runs in the session, with no subagent.
- SOUL asks for a line of progress on a long run, and for parallel work only when it saves real time.
- The manual is 28,988 bytes, down from 28,993, with the mock skill and its folder added.

### Fixed
- Under Claude Code and Codex, the hooks and the tool server start in the home, where Bun obeyed any
  `bunfig.toml` or `.env` file it found, so one the agent wrote there could run code outside the
  sandbox. They, the mods' commands, the status line and the home scripts the server starts now name
  the plugin's own `bunfig.toml` and load no `.env` file. Your keys in `.state/secrets/.env` load as
  before; one kept in a `.env` in the home's top folder no longer does.
- explainroo runs without the `.npmrc` or packages of the video's folder, for the same reason.
- Text Claude Code injects into a conversation (a subagent's report, a skill's instructions, an image note)
  was saved as if you had typed it, so the compile could record it as your correction. It now has its own
  `**Host:**` label in the session log. Logs already written keep their labels.
- The SEO audit's indexing check compared Google's verdict to a label the API never returns, so it
  flagged every page. A domain property (`sc-domain:`) now works in the audit and the WordPress skill.
- The SEO and WordPress skills described their tools as shell commands from an old CLI; they now name
  the real arguments and results.
- The flywheel looked for roadmap data under a name `roadmap.html` no longer uses, so it missed it.
- The compile skill says what its prompt really holds, and sends lasting facts about you to
  `knowledge/user/`, with `USER.md` changed only when its headline does.

### Upgrade
- `settings: mandatory` — add `Skill(agentlayer:mock)` to `permissions.allow`.
- `template/AGENTS.md: mandatory` — Memory Routing: the reporting skills' row names the mock skill
  and `reports/mocks/`.
- `template/CLAUDE.md: mandatory` — Claude Code Context Loading: a rule with no `paths` globs loads
  in every session.
- `template/SOUL.md: optional` — Core Truths: "Do the thing" asks for a line of progress on a long
  run, and "Many arms, one brain" for parallel work only when it saves real time.
- `manual: optional` — only if you keep keys in a `.env` in the home's top folder: move them to
  `.state/secrets/.env`, since the plugin no longer picks that file up.
- `manual: optional` — Codex only: the upgrade rewrites `.codex/`, so run `/hooks` in your next Codex
  session and trust the changed entries; until then Codex runs none of them. Then restart your open
  Codex sessions. The agent's status line needs Codex 0.178.0 or later.
- `manual: optional` — Antigravity only: paste the `statusLine` and `title` entries from the note the
  upgrade writes to `.state/updates/antigravity-user-config.md` into
  `~/.gemini/antigravity-cli/settings.json`, over the ones there.

## [1.6.1] - 2026-12-22

### Changed
- The heartbeat's cmux tab takes the agent's emoji and name while it runs (`🐙 Ada #background`
  rather than `Heartbeat #background`), so with several agents each runner tab says whose it is.
  The trailing `#background` still keeps it out of the cmux Manager's session list.

### Fixed
- A Start, Discuss or file click in an agent's cmux sidebar opened in whichever workspace was in
  view, which could be another agent's, since the Dock belongs to the window. It now opens in the
  workspace at the agent's home: the one in view when it is, else another at the home in the same
  window, else a new one titled with the agent's name. cmux switches to it, which also lines the
  Dock tab up with the workspace again.

### Upgrade
None — code-only, no bun install or HOME changes.

## [1.6.0] - 2026-12-21

Every home gets a web sidebar beside its dashboard, which in cmux is a Dock tab of each agent's own
whose buttons the heartbeat runs, replacing the native cmux sidebar. The media skill makes videos,
and the places the plugin meets something that comes in kinds share one adapter layout.

### Added
- `dashboard.sidebar.html`: one page every home gets beside its dashboard (inbox, jobs, tasks,
  projects, goals, reports and recent files), written on each dashboard rebuild and opened from disk
  in any browser. Its data is also written as plain JSON to `.state/cache/sidebar/data.json` for any
  app that reads a file.
- In cmux, each agent's sidebar is a chromeless Dock tab titled with its name, from its own control
  in `~/.config/cmux/dock.json`. `workstations sidebar install` adds the control, backed up first,
  and brings a closed tab back; the operator's own Dock controls are never touched.
- The sidebar's buttons run while the agent's heartbeat runs in a cmux tab: the runner is the page's
  bridge, one click at a time in its own home, and the page copies the command otherwise. A file
  clicked in the sidebar opens as a tab of the workspace you're in, markdown formatted.
- Run now reads Requested, then Queued (with what it waits behind) or Running, and stays disabled
  until the run is done. The heartbeat's cmux tab is titled "Heartbeat #background" while it runs, so
  the cmux Manager (0.8.1 or later; its install line updates an older one) leaves it out of your
  sessions.
- Making videos: the media skill takes a kind of video through a short wizard to a brief with a
  source for every fact, then builds it. Explainers and product demos go to explainroo, fetched by
  npx at a pinned version when you set it up; every other kind is a built-in film recorded frame by
  frame and encoded with ffmpeg. Nothing posts, shares, signs in or spends money.
- A Video pack in configure-skills grants the video tools, checks what each engine needs on the
  machine, and offers explainroo's one-time download (about 860 MB) through `video_setup`, which asks
  every time.

### Changed
- Workstations, hosts, helpdesk and the secret store each sit behind one adapter layout (a contract,
  a registry and an adapter per kind), and which one is in use is read from the machine, never
  assumed. The CLI is family first: `workstations sidebar install|refresh|act` and
  `workstations cmux settings` replace the `cmux` group.
- The installer takes the one workstation already on the Mac without asking, asks with a pick list
  when there are none or several, and no longer refuses cmux 2.0. `--workstation=<name|none>`
  replaces `--cmux` and `--no-cmux`.
- The cmux toolbar's Sessions button opens the cmux Manager. The cmux settings check counts the
  button an earlier version recommended as missing and gives the one to paste.
- A command handed to you for a `!` paste always keeps its `cd` in a `( cd … && … )` subshell, so
  your session stays where it was. The manual is 28,993 bytes, down from 28,996.
- Notes and proposals no longer ask the agent to name a cmux workspace; an older ledger's workspace
  field is dropped on read.
- "Refresh my sidebar" reports a failed write instead of saying the sidebar is current, and
  `workstations sidebar refresh` exits 1 with the reason.

### Fixed
- The heartbeat's beat landed only every other minute when the lock's version drifted, which could
  count a live runner as gone.
- A run due within the minute, such as a Run now held by the warm-up after a restart, waited a minute
  more: the tick asked for the next one a full minute after itself, just after the runner's next
  pulse.

### Removed
- The native cmux sidebar (`~/.config/cmux/sidebars/agentlayer.js`), its console pane, and the
  `cmux-custom-manager` dependency.

### Upgrade
- `deps: required` — `cmux-custom-manager` is removed; run `bun install` in the plugin root.
- `settings: mandatory` — add `mcp__plugin_agentlayer_agent__video_setup` to `permissions.ask`; the
  server refuses it in a home whose `permissions.ask` doesn't name it.
- `template/AGENTS.md: mandatory` — Platform: a command handed over for a `!` paste always keeps its
  `cd` in a `( … )` subshell.
- `template/knowledge/concepts/agent-responsibilities.md: optional` — "the cmux sidebar" becomes
  "the sidebar".

## [1.5.0] - 2026-12-18

Keys can leave plain text for the system's secret store, an agent can bill its own Claude account
with one setup line, and a PR card is sized to what's new on the pull request.

### Added
- A line in `.state/secrets/.env` can read `KEY=@secret:system`: the value sits in macOS Keychain,
  Windows Credential Manager or the Linux Secret Service instead of the file. A tool reads it the
  first time it needs it, and a key that can't be read fails that tool with the reason, after 30
  seconds at most, never falling back to another key. Database connections, GitHub tokens, the
  search and SEO keys and helpdesk credentials can move. `keys set | move | delete | list`, run in
  your own terminal, never print a value, and configure-skills' Secret store row walks moving keys
  in and back. `keys set` on a stored key replaces its value, read back before it counts, to rotate a
  password or renew a token. Session captures still redact a stored value, by a fingerprint kept in
  `.state/secrets/fingerprints/`, without reading it. Plain lines work as before and stay the default.
- A Claude account row in configure-skills: an agent bills its own Claude subscription with a token
  in `.state/secrets/.env.claude.json`, started with `agent`. One script asks for the token without
  showing it, saves it owner-only, and puts the current `agent()` in your shell profile after
  copying the profile to `.state/updates/`. The token can live in the secret store too, read by the
  home's launcher, and the installer shows the `agent` step once an agent has a token. After moving
  the token to the store, start a fresh session: Claude Code resumes an older one with the settings
  file it had, which now holds the store reference in the token's place, and gets a 401.
- Each responsibility has a category (engineering, planning, briefings or brain), shown as a badge
  on its HEARTBEATS card with filter chips on the shelf, and as a second badge on the INBOX cards it
  posts.
- PR cards for what's new: code pushed since your approval gets a short catch-up card, a message
  with no new code an answer card, a finished review that never reached GitHub a card that sends it,
  and replies already saved a card that posts them without running again.
- A card that drafts says when your unsent pending review on an older commit blocks the new draft,
  and a PR card names a stored GitHub token it couldn't read.
- The Xcode pack allows `xcrun xcodeproj` and adds it to the sandbox exclusion it hands you, since
  its writes fail sandboxed. The Xcode rules describe the JSON project format (`project.xcproj`),
  route Xcode 27.3's MCP tools (per-file diagnostics, named test runs, coverage, String Catalogs,
  field data) and its five new skills.

### Changed
- An approval sticks through a comment you leave after it. A merge of the base isn't new work, and
  a PR card leaves once the pull request merges or closes.
- Dismiss on a PR card holds for that commit; a push, a message, a new request or a newly finished
  review brings one back. Other cards still come back after a week.
- `engineer review` reuses a complete review of the same head instead of running it again, every
  review agent gets the home's hard rules, and the catch-up keeps the full review's safeguards.
- A review removes its worktree even when an earlier review left it, and the worktrees job offers
  review worktrees git hasn't touched for a day, with their branches.
- A check announces each new card, and only a new one.
- configure-skills names at most two of a pack's missing parts, then "+N more", so a long status
  no longer turns its group from a table into cards.
- Run now hides on a sidebar card while its run is requested, and returns once the request ages out.
- The cmux sidebar install and the installer refuse cmux 2.0, which dropped classic custom
  sidebars. The sidebar runs on cmux 0.65.2 up to 2.0.
- The agent can't write `.state/secrets` or a `bunfig.toml` anywhere in its home, which Bun would
  read when the plugin's hooks start there with your rights. Codex can't refuse one file, so its
  capability row says the `bunfig.toml` gap stays open there.
- The Xcode rule is 5,610 bytes, up from 5,462.

### Fixed
- A tool whose error has no message, like a refused Postgres connection, names the cause instead of
  answering a bare "Error:".

### Upgrade
- `deps: required` — `cmux-custom-manager` moves to `98183ab`; run `bun install` in the plugin root.
- `settings: mandatory` — add `Edit(//**/.state/secrets/**)` and `Edit(/**/bunfig.toml)` to
  `permissions.deny`, beside `Read(//**/.state/secrets/**)`.
- `manual: optional` — Xcode pack only: merge the plugin's `templates/rules/xcode.md` and
  `templates/rules/xcode-project.md` into `.claude/rules/`, or copy each over an unedited one;
  configure-skills keeps an existing rule. Then run configure-skills → Xcode → Update a setting →
  Permissions + sandbox: it allows `xcrun xcodeproj *` and hands you the sandbox exclusion with
  `xcrun xcodeproj *` added to paste.
- `manual: optional` — an agent on its own Claude token keeps working with the `agent()` you have.
  To keep the token in the secret store, run configure-skills → Claude account: it puts the current
  `agent()` in your shell profile and hands you the `keys move` line for the token.

## [1.4.2] - 2026-12-15

The PR cards stop re-posting a pull request with nothing new on it, and reviews in a worktree get
their build back.

### Added
- `browser_record` takes `click`, `hover`, `type`, `press` and `screenshot` steps, opens a local path
  like `browser_screenshot`, and returns the screenshots it took. A step that matches nothing fails
  after 10 seconds, naming the step. It runs in the server, so a page can be clicked through where a
  sandboxed shell can't launch Chromium.

### Changed
- A PR review's chat reply ends on a fixed template: the verdict as the GitHub button to press, the
  pull request link, the summary comment quoted, two lines for each top item, a count of the rest,
  and the link where the review is submitted.
- A PR run's banner says what the run did, not what its flags asked for. A gate handed to you is one
  line ready to paste, and a corrected description names no unpushed commit.
- Each kind of INBOX card in the cmux sidebar has its own badge colour and icon: a session's proposal
  pink with sparkles, the tasks job's cards green with a checklist, other jobs' teal with circular
  arrows, and a note blue. Badges read in lowercase.
- The manual asks the agent to show each file as its own whole path on its own line, relative inside
  the home, so it stays one link you can click instead of a folder and bare names or a wrapped path.
- The manual is 28,996 bytes, up from 28,993.

### Fixed
- A PR card is raised only by a comment newer than your last review or comment on the pull request.
  Answering the newest comment no longer re-posts the PR keyed to an older one, and a review owed for
  a push is keyed by its head alone.
- A responsibility whose card lane is full retires its lowest card for one that outranks it, instead
  of stopping on needs-you. The retired card comes back once there is room.
- `github_review_draft` adds a call's comments and replies when GitHub refuses a summary on a pending
  review begun without one, and lists the summary in `skipped` to paste when you submit.
- The install sandbox lets a package write the `.env` it ships under `node_modules`, so pnpm installs
  in PR review worktrees no longer fail. The project's own `.env` stays refused.

### Upgrade
- `template/AGENTS.md: mandatory` — the Platform section's line on showing a file asks for one whole
  path per line, relative inside the home.

## [1.4.1] - 2026-12-14

The PR jobs stop acting on repos by themselves. They post a card per pull request instead, and the
review or fix runs in a session you watch, so grants and a run's own worktrees are gone.

### Added
- `install_dependencies` runs a checkout's own package manager in a sandbox on macOS: it writes only
  to the checkout and the package manager's store and caches, uses HTTPS and DNS only, reads no
  secrets and sees none of the server's tokens. It asks first. `setup_worktree` installs a new
  worktree the same way, so a teammate's install scripts no longer run with your full rights. Off
  macOS it runs unconfined and says so (`confined: false`).
- `covers` and `replaces` agreement keys. The goals, self-review and briefing jobs declare what they
  cover, and sync skips those cadences while the job is on, so it no longer asks for this week's
  goals or chains a briefing a job already writes. A home copy of a shipped job names it in
  `replaces` and takes its covers, and the dashboard and cmux sidebar stop offering the shipped one
  beside it.
- `github_sweep` takes `everyTeammate`, every open teammate PR that isn't a draft and that you
  haven't reviewed, and can be scoped to whose pull requests it reads and whether it reads checks.
- `setup_worktree` reuses the checkout that already has the branch (`reused: true`) while it's clean,
  brings a copy that only trails `origin` level, and refuses one that went its own way. It and
  `remove_worktree` take `build` and `clean` to skip the checkout's own scripts.
- Heartbeat cards in the cmux sidebar fold to two lines with a chevron, like inbox cards. Turn on, the
  gear and Take a look go to a session already open about the job, and while one is open the off
  card turns blue and reads Turning on.
- INBOX in the cmux sidebar filters by kind: open, it shows a chip for each kind of card (the job
  that made it, `Proposal` or `Note`) with how many there are, and picking one or several shows only
  those. INBOX's cards and the heartbeat cards no longer shade under the pointer, so a long list
  scrolls smoothly.

### Changed
- `pr-reviews` and `pr-replies` are check jobs: no agent and no model. Each sweeps the configured
  repos and posts one card per pull request waiting on you, a teammate's that you haven't reviewed or
  that changed since, or your own with comments to answer. A push or a new comment raises a fresh
  card, and a merge, close, return to draft or your pending review retires it. Start runs the
  engineer skill's review (`--draft`) or replies (`--commit --draft --describe`) in a session you
  watch. `ci` is the third lane of the same sweep, and skips drafts too.
- A draft pull request owes nothing, a review request or a push included, until it's marked ready.
- Grants are gone: no job commits, merges, drafts a review, updates a PR or installs on its own.
  `responsibility_grant` is `responsibility_commands`, which sets the shell commands a job runs, and
  the upgrade moves its permission rule. Git in a run only reads.
- The engineer skill's PR playbooks run attended only. `--unattended` is gone, and `--draft`,
  `--commit` and `--describe` answer the closing question up front. Replies merges the base in only
  when the fetch synced and the local branch holds the PR's head.
- A review no longer offers to open a tests PR: its probes go with its worktree, and a failing one
  travels in its finding's comment. A review or replies run ends with the link to the pull
  request's changes, where the pending review is read and submitted.
- `github_pr_update` and `github_pr_update_branch` refuse a pull request you didn't open.
  `github_pr_update_branch` still asks every time.
- A check job's daily cap is whatever its schedule allows, since it spends no model, and it takes
  Run now like an agent job.
- A job that lists `Agent` in its tools fails validation: a run's answer is its end, so an agent it
  started would be cut off unrecorded.

### Fixed
- A run stored before an update turned its job into a check ends unstarted, as interrupted, instead
  of starting on its old brief and tools.
- A tab closed during `/heartbeat off` releases the runner lock at once, instead of holding it for
  three minutes while the sidebar offered a Start heartbeat the lock refused.
- A pending review left on an older push no longer hides a teammate's PR that moved on.
- `github_pr_checks` reads a PR with no checks as none failing, and checks GitHub wouldn't give are
  never read as passing.
- The 1.4.0 upgrade no longer drops a capture an open session on older code was writing the moment
  it moved the queue: the moved queue is read until it stops growing.

### Upgrade
- `deps: required` — `cmux-custom-manager` moves to `7ea7ae0`; run `bun install` in the plugin root.
- `settings: mandatory` — add `mcp__plugin_agentlayer_agent__install_dependencies` to
  `permissions.ask`, since an install runs a checkout's own scripts with the network on, and move
  `mcp__plugin_agentlayer_agent__responsibility_grant`'s rule to
  `mcp__plugin_agentlayer_agent__responsibility_commands`.
- `manual: optional` — restart your other open sessions once the upgrade is done, then run
  `/heartbeat` again in the runner's tab. A runner still on 1.4.0 can drop model runs the new tick
  starts. A `pr-replies` or `pr-reviews` job you switched on stays on and posts cards from its next
  tick; the grants it held lapse, with nothing to do.

## [1.4.0] - 2026-12-14

The agent takes on ongoing jobs. Responsibilities are written agreements the heartbeat runs on its
own, and the heartbeat is now one CLI command anything can keep ticking, cron included, with a
Claude Code tab as the runner for model work and an inbox the outside world can write to.

### Added
- Responsibilities: one file per job in `extensions/responsibilities/`, each an agreement (what it
  owns, its schedule or the events it answers, when it speaks, what it may read and do, done-when,
  a review date). The `responsibilities` skill takes one on with you (interview, grants one by one,
  a hand-run pilot with the empty case), suggests some from your own work, and reviews what runs.
- The routines ship as proposed responsibilities you switch on: the morning brief and evening wrap
  run unattended; weekly and monthly goals and the monthly self-review post a card at the right
  time. `pr-replies` and `pr-reviews` answer review threads on your PRs and draft reviews of teammates'.
- `heartbeat tick`, the whole heartbeat as one idempotent CLI command. A cron line or LaunchAgent
  keeps it going with no Claude open: cards post, review dates and end dates hold, lost runs end,
  and model work waits for a runner.
- The runner: one Claude Code tab per home that ran `/heartbeat` spawns the model work on your
  plan, holds each run to its agreement through a guard, and refuses a second tab. A killed tab
  reads "no runner" (with cron) or "stopped" on every screen, and its runs end as interrupted.
- The heartbeat's inbox, `.state/inbox/`: one JSON file per event. A webhook app, a script or
  `heartbeat emit <kind>` drops one in; a job answers it with `on:` in its file, and its run's
  brief quotes the event as untrusted input.
- The dashboard's Heartbeats page (Now, Jobs, Runs), which reloads each minute while open, the
  cmux sidebar's Heartbeats switch, and a status-line word when the heartbeat stopped or has no
  runner, all read from one view the tick writes.
- A run that has something to say leaves a card in the inbox: what it found, the report it wrote,
  and a Start that walks you through it. A job keeps one such card: a newer run's replaces it, and
  it never counts toward the ten a job may have waiting.
- `/heartbeat list` lists every job from any tab. The cmux sidebar groups jobs as the dashboard
  does (Needs you, On, Off) and offers the off ones with Turn on. A tab refused the runner says
  which session holds it and how to move it.
- Check jobs: plugin code the heartbeat runs with no model and no runner, cron included, posting a
  card for what it finds and retiring it once it no longer holds. Two ship switched on: `updates`
  asks GitHub every two days (over git, no token) for the newest release and words its card for
  how the plugin is installed here (a Claude Code or Codex marketplace, a clone, or a fork, which
  merges the release's tag), or offers the upgrade when the home lags its plugin; `sync-due` offers a
  full sync once the last one is three days old. Two are offered: `ci`, for failing checks on your
  open pull requests, and `worktrees`, for finished worktrees nobody is using.
- A full sync feeds the inbox: what it found and you didn't take in its closing questions waits as
  a card, and a finished sync raises `sync.completed`, so a job can run after it with `on:`.
- The `orchestrator` skill: every session of the home, on every host, in one view grouped Needs
  you, Working, Review before closing and Quieter, with facts from each one's transcript, live
  state and own worktree, never a verdict. On your yes it tells your open Claude Code sessions
  something, with one approval for the exact text and recipients, or brings your pull requests up
  to date with their base. `sessions roster [--json] [--hours=N] [--all]` is the same view from
  the CLI, read on this machine with no network.
- `github_pr_update_branch` merges a PR's base into its branch on GitHub, as its Update branch
  button does, only at the head you previewed. It asks every time, refuses a fork's branch, a
  conflict or a head that moved, and reports updated, pending or refused. `github_pr_view` says, when
  asked, how far an open PR is behind its base, and `github_pr_list` returns the head commit, the base,
  the fork flag and the merge state.
- The cmux sidebar's buttons run in the agent's console, `cmux console`: a quiet pane split below
  the home that runs only Start, Later, Dismiss, Run now, Pause, Resume and Clear, on an exact id
  or job name. cmux runs it with no typed command line, keys typed into it never reach a line, `q`
  closes it, and it closes itself three seconds after its last tap is done. Each tap shows as one
  line there (✓, ↻, ·, ✗), and under its card for ten minutes, a failure in orange.
- The home card, pinned at the top of the cmux sidebar's INBOX and shown even while INBOX is folded:
  the agent's heartbeat as one purple card under its emoji (grey while there's no heartbeat), its
  health in a coloured word (Live, No runner, Stopped, Off or Waiting on you), with what it's doing
  and the newest action, and a tap that brings the home tab forward. With no heartbeat it offers to
  start one in the workspace you're in. The Heartbeats shelf no longer repeats the heartbeat's own
  status, and a failed job's Clear takes Pause's place. A section with nothing in it no longer folds.
- A tab that becomes the runner welcomes you to the agent's home, with what to try there, and its
  band reads 🏠 Home.
- Clear: `responsibility clear <name>`, the `responsibility_clear` tool and a Clear button set a
  failed job back to idle and retire its run's card, for a failure that needs nothing from you.
  Take a look clears one when it finds nothing to fix.
- The dashboard's Today tab shows the inbox, so a home without cmux sees what the agent surfaced on
  its own, the `updates` and `sync-due` cards included: newest first, a card put off with Later
  hidden until its time, each with its badge, one line and the commands that start, put off or
  dismiss it. Outside cmux, Start prints the command that opens the session and leaves the card
  waiting.
- A job's grants and commands change only through `responsibility_grant`, which asks you. When a
  team plugin changes a job you switched on, switching it on again asks for both again, and a seed
  bundle's jobs arrive without them. A job's `writes` can't name the home itself, a dot folder or
  `extensions/`, where its own agreement lives.
- `github_review_draft` drafts comments and replies into your pending GitHub review, which nobody
  sees until you submit. The PR playbooks end on one question (draft, commit, or paste), with
  `--draft`, `--commit` and `--unattended` for a run nobody watches.
- The `media` skill takes a YouTube link: `media_fetch` uses captions a person wrote when the
  video has them, and otherwise transcribes its audio on your Mac (`yap`, macOS 26+, and
  `ffmpeg`), the same engine as a recording, since YouTube's machine-made captions misspell names
  and jargon. Only where nothing can transcribe (Linux, Windows) do they stand in, labelled as
  auto-generated. The transcript comes back under a heading per chapter
  with the title, channel and date, wrapped as untrusted, and `video: true` also downloads the
  video for screenshots. It runs only YouTube's extractors, leaves your own yt-dlp settings and
  cookies out, refuses playlists and live streams, and asks you before each link. Links to other
  video sites aren't fetched. It runs the latest yt-dlp through `uv` (`brew install uv`). A
  capture folder is named after the video, and the transcript says where its words came from;
  when captions it tried fail, `source.json` says why.
- A YouTube video can go into the brain: "keep what this video says" runs the media skill's
  `remember`, which captures the summary, its source and the transcript into the inbox, and the
  next compile files what it teaches into a concept article. `capture` on a YouTube link points
  there, since it would capture the page without the talk.
- Two new packs. **Media** checks the programs the media tools run (`uv`, `ffmpeg`, and `yap` on a
  Mac) and gives the install line for each one missing. **Search** is Perplexity, now a pack of
  its own: the `web_search` permission, your `PERPLEXITY_API_KEY`, and a walk through the
  account, the API credits and where the key goes.
- When it adds an agent or prepares the machine, the setup guide asks which packs to get ready
  (Media and Search, the two that need something on the machine or an account) and shows only
  their steps: ffmpeg and yap for Media, with uv
  required, and the Perplexity sign-up for Search. `--packs media,search` (`-Packs` on Windows)
  answers without asking, and setup walks the packs you picked first.
- The `move-in` skill brings your history in: what a web AI app knows about you (one prompt, its
  reply captured) and your local agent history (`history_scan`, then the folders you pick, with a
  size warning and an estimate, `history_import`, summaries and the compile). Setup runs both once
  the home exists, and the first session's welcome offers to absorb what you picked.
- `footprint` lists everything AgentLayer put on a machine, and how to remove each piece; the
  setup guides walk through removing it.
- Slack reads any number of workspaces. `slack auth` signs in to one more each time (`--client-id`
  for a workspace with its own Slack app, `--team` to sign in again with the app it already uses),
  and each workspace keeps its own sign-in and its own channel map. There is no default workspace:
  a pasted link reads from the workspace it names, a channel id is found wherever it lives, and a
  `#name` two workspaces share comes back as ambiguous. Every `slack_*` tool takes `workspace`;
  whoami, channels, search and waiting cover every workspace, tag each item with its own, and
  name a workspace whose sign-in stopped working instead of failing.
- Antigravity names a session's terminal tab after its conversation, so the tab and its cmux card
  read like a Claude Code one instead of `agy`. The setup note adds a `title` command beside the
  status line, and keeps one you set.
- An Antigravity session in a home reads waiting on a permission while its approval prompt shows,
  so the orchestrator and the dashboard's Sessions list it under Needs you. The status line reads
  the prompt, since no Antigravity hook fires for one. The cmux sidebar still shows the session as
  running: cmux's own Antigravity hooks can't see the prompt.

### Changed
- The Browser pack is Playwright only: screenshots, PDFs, page text and flows. Perplexity moved to
  the Search pack; a home that already had it set up reads as Search ready, with nothing to redo.
- Team plugins Codex has on are found from Codex's own config and plugin cache, no longer by running
  `codex plugin list`, which reached Codex's servers each time the plugin looked (every 15 minutes).
- `slack_whoami` lists every signed-in workspace, each `ok` or with its `error`, and
  `slack_waiting` checks each workspace's own map's External sections by itself, with `unmapped`
  per workspace. Each workspace has its own channel map, tied to it by `slack_team` in its
  frontmatter; a new one is `concepts/slack-channels-<workspace>.md`.
- `.state/` has four drawers: `ledger/` (job history, proposals, notes, notices; tracked in the
  home's history), `inbox/`, `cache/` (rebuilt any time) and `live/` (what matters while
  something runs or waits). The upgrade moves every home.
- The heartbeat's pane and its multi-line band are gone: the band is one line linking to the
  dashboard's Heartbeats page, and the Scheduler page is replaced by it.
- Every read-modify-write of the proposals deck, notes, notices and cadence takes a lock, so two
  sessions never lose each other's change.
- Run now starts a job even when it has used its own runs for the day (the home's daily cap still
  holds), and a sidebar tap says what it came to. A running job offers no Run now.
- A sidebar tap no longer types into a Claude Code tab, the runner's or any other; the home card
  stands for the runner's tab, so the Manager doesn't list it twice. Start heartbeat opens in the workspace
  you're in.
- A run cut off because its runner closed or the heartbeat was turned off reads Interrupted, not
  Failed: the job stays as it was, runs again on its schedule, and posts no card or alert. The heartbeat counts your own prompts in the
  runner's tab as you being around, so working only there keeps the brain refresh and `tasks`
  running.
- Proposals and notes share one Start, Later and Dismiss; a retired card leaves the deck after a
  day, and a run's card holds at most 8,000 characters of its answer, as `proposal_add` does.
- A schedule is checked once, the way it runs: day names like `0 9 * * MON-FRI` work, and an
  impossible time is refused when the job is saved. The CI and worktrees checks retire the cards
  of every repo they read, even when another repo didn't answer.
- Claude Code's status line redraws every 30 seconds as well as on the session's own events, so the
  heartbeat's state from another tab shows without a prompt; the upgrade adds `refreshInterval` to
  the home's entry.
- A card's buttons take the card's colour. A job on duty is blue, a running one green, one that
  needs you red.
- Taking on a responsibility ends its pilot on a question with choices: save it as a pilot, change
  something first, or don't save.
- Every mod's repeating timer is built from one-shot timers: the host's repeating timer never fired
  in a live session, which stopped the runner's one-minute beat.
- New Codex homes, and homes with no model set, get gpt-6.3-astra at high effort; a home still
  on the old default, gpt-6.2-sol, moves to it.
- Codex setup and upgrade set `features.omit_skill_descriptions = false` unless the home already
  sets it. This uses more context so Codex can match everyday requests to skill descriptions,
  which Codex 0.176.0 began hiding by default.
- SOUL's core truths: figure things out by trying them, and never preach.
- `hosts status` says Antigravity's session banner still arrives in the first reply on 1.5.30:
  `user_markdown` no longer crashes its hook runner, but Antigravity draws nothing from it, and no
  hook runs before your first message.
- The manual is 28,993 bytes, up from 28,968: its `.state/` line names the drawers, and its
  Session Rules section, which repeated Context Loading, is gone.

### Fixed
- `upgrade` on a home already at the installed version still adds the permission rules it's
  missing, before the Codex wiring reads them, so a tool or grant added under the same version
  (an ask-only tool the server would otherwise refuse) reaches the home.
- Deleting a job's file forgets its state, so a new job with the same name starts fresh instead of
  inheriting the old one's timer and history.
- Parallel Slack reads in one session that meet an expired token share one refresh, and a refresh
  never writes over newer tokens another process saved.
- A secret pasted as `NAME_KEY=value` (`SERPAPI_KEY`, `GH_TOKEN` and the like) is scrubbed from
  session logs, captures and imported history; only a token-shaped value counts, so code after such
  a name is left as it is.

### Upgrade
- `script: required` — run skills/upgrade/scripts/1.4.0.ts: sorts `.state/` into its drawers,
  merges the decks and notices into `ledger/`, folds each job's file into the job book, and turns
  waiting Run now requests into inbox events. A
  job a 1.3 tab may still be running makes it wait, naming the time. First, a Codex home whose
  `.codex/config.toml` sets `model = "gpt-6.2-sol"` moves to `gpt-6.3-astra`; any other model,
  and a home with no Codex config, is left as it is. Last, a Slack sign-in moves to its
  workspace's own file (a newer sign-in made since stays) and `slack-channels.md` is stamped with
  that workspace's `slack_team`, keeping its name; a sign-in it can't move is removed, and the
  report gives the `slack auth` command to sign in again. Slack reads nothing in the old format,
  so until this runs, `slack_whoami` lists `slack-tokens.json` as not a sign-in and Slack reads
  nothing: run the upgrade rather than signing in again.
- `deps: required` — new dependency `croner` (job schedules), and `cmux-custom-manager` moves to
  `a977e50`; run `bun install` in the plugin root.
- `template/AGENTS.md: mandatory` — the Knowledge Structure's `.state/` line, and the Session
  Rules section removed.
- `template/SOUL.md: optional` — "Figure it out" adds trying things; "Stay humble about access"
  adds never preaching.
- `template/knowledge/concepts/agent-responsibilities.md: optional` — how the agent keeps its
  responsibilities now.
- `settings: mandatory` — add `mcp__plugin_agentlayer_agent__responsibility_grant`,
  `mcp__plugin_agentlayer_agent__github_pr_update_branch` and
  `mcp__plugin_agentlayer_agent__media_fetch` to `permissions.ask`: a grant lets one job act on its
  own, an update merges a PR's base into its branch on GitHub, and a fetch sends a downloader to a
  link outside the sandbox, so you approve each.
- `settings: mandatory` — add `Skill(agentlayer:responsibilities)`, `Skill(agentlayer:orchestrator)`,
  `Skill(agentlayer:move-in)`, and the `mcp__plugin_agentlayer_agent__` tools `history_scan`,
  `history_import`, `responsibility_status`, `responsibility_write` and `responsibility_clear` to
  `permissions.allow`, so the new skills and core tools never prompt (`responsibility_grant` still
  asks, and `responsibility_write` refuses grants and commands); in a home with the GitHub pack,
  add `mcp__plugin_agentlayer_agent__github_review_draft` too.
- `manual: optional` — to transcribe YouTube links and recordings, set up the Media pack from
  configure-skills: it checks `uv`, `ffmpeg` and (on a Mac) `yap`, and gives the install line for
  any that's missing.
- `manual: optional` — restart your other open sessions once the upgrade is done, and run it again
  if its report lists a conflict. Then run `/heartbeat` in one Claude Code tab to make it the
  runner, and, to keep the heartbeat going with no Claude open, add the cron line from the docs.
- `manual: optional` — Antigravity only: paste the `title` entry from the note the upgrade writes to
  `.state/updates/antigravity-user-config.md` into `~/.gemini/antigravity-cli/settings.json`,
  beside `statusLine`, so each session's tab carries its conversation's title.

## [1.3.1] - 2026-12-09

Antigravity runs setup and upgrade on its own and shows the agent's status line, and Codex
sessions get the plugin's review and research agents.

### Added
- Antigravity can run init and upgrade. They write the home's wiring (`.claude/`, `.codex/`,
  `.agents/`, `.mcp.json`) through a new `wiring_write` tool, which only Antigravity sees, and
  Antigravity asks before every call.
- Antigravity shows the agent's status line, its cost and quota buckets included. The setup note
  adds it when there is none and keeps your own.
- Codex sessions get the plugin's review and research agents: the Codex wiring writes each into
  the home's `.codex/agents/` as `agentlayer-<name>.toml`, and never writes over or removes an
  agent of yours.
- Codex saves a long session every ten turns through a background turn-end hook, and never
  captures a subagent's turns.
- The upgrade refreshes Codex's copy of the plugin when it's stale, a copy whose skills changed at
  the same version included, so it's no longer removed and added by hand.
- A team plugin lends its browser flows from Codex's and Antigravity's plugin lists too, not only
  Claude Code's.
- A fifth seeded concept, agent responsibilities: handing the agent ongoing outcomes, one written
  agreement each. The upgrade copies a shipped concept a home lacks, and offers what a newer
  version adds to a home article of the same name.
- The session radar titles Antigravity sessions from Antigravity's own summaries.
- `hosts status` gains a Status line row, and names the home a copied home's Codex wiring still
  serves.

### Changed
- A home run only from Codex or Antigravity no longer needs Claude Code installed. Claude Code is
  required where the home's settings enable the plugin.
- Antigravity's floor is 1.5.27 and Codex's 0.175.0. Under Antigravity, the session start sends
  only the part of the manual Antigravity didn't read itself, and MCP calls get ten minutes.
- Codex's session context is capped at 32,000 tokens (past that, Codex saves it to a file and
  shows a preview), and the agent's MCP server gets a 600-second tool limit and 30 seconds to start
  when the home sets neither.
- Codex runs the agent's own tools without asking, as Claude Code does; the ones a home rule asks
  about (`curl_run`, `seed_import`, `github_pr_create`) still ask.
- Codex's plugin list shows AgentLayer's logo, icon and brand color, with a short description that
  fits.
- sync, upgrade, adversarial-review and humanizer are each a short skill with playbooks, so every
  skill fits the 24 KB Antigravity reads. The instructions moved word for word.
- Self-review nominates any article of 20 KB or more whatever its age, and can slim or retire one.
  The compile keeps concepts under 20 KB and points at a repo's own docs.
- The Xcode project rule checks weak linking with `dyld_info -imports` (`nm -m` can miss framework
  imports) and adds traps for test targets, 0-run results, package stacks, shared local packages
  and render batches. The Swift rule adds two concurrency traps and the paths only a device reaches.
- The plugin's homepage and the installer banner point at agentlayer.one/oppi.

### Fixed
- The policy hook grants a write outside the home's folders only from an Edit allow, as Claude
  Code does; a Read or Write allow no longer lifts the ask. Under Antigravity it now asks before a
  file a home rule asks about.
- One damaged conversation record no longer stops the others from saving, and a short Antigravity
  conversation is always recorded.
- A server started from roots never acts on a home inherited from the shell that launched it.
- The plugin finds Codex's own files where Codex keeps them, in `CODEX_HOME` when it's set, for the
  setup, the session radar, team flows and self-review alike.
- The researcher agent loads under Antigravity, which still never runs it.
- Under Antigravity, the session banner opens the first reply, before its first tool call: the
  model is asked in plain text, where a markup comment read to it as a hidden instruction.
- The setup guide's cmux, Bun and Claude Code cards no longer read a folder path as an outdated
  version.
- The `hosts status` label column fits its longest label.

### Upgrade
- `template/rules/swift.md: optional` — two concurrency traps and the paths only a device reaches.
- `template/knowledge/concepts/agent-responsibilities.md: optional` — the new seeded concept.
- `manual: optional` — Xcode pack only: merge the plugin's `templates/rules/xcode-project.md` into
  `.claude/rules/xcode-project.md`, or copy it over an unedited one. The weak-link check moves to
  `dyld_info`, and the new traps are added.
- `manual: optional` — Antigravity only: update `agy` to 1.5.27 or later (`agy update`), then paste
  the note the upgrade writes to `.state/updates/antigravity-user-config.md` (the status line and
  the ask before `wiring_write`) into `~/.gemini/antigravity-cli/settings.json`.
- `manual: optional` — Codex only: update Codex to 0.175.0 or later. The upgrade rewrites
  `.codex/` (the custom agents, the turn-end hook) and refreshes Codex's copy of the plugin, from
  any host. Then run `/hooks` in your next Codex session and trust the changed entries: Codex takes
  that approval only from inside itself.

## [1.3.0] - 2026-12-06

A team's plugin can carry its own browser flows, and the installer sets up an agent on a team's
plugin or from any clone. A home's flows move to `extensions/flows/`, beside its skill extensions.

### Added
- The installer sets up an agent on a team's plugin: `--team` names the plugin to install from a
  marketplace, which `--marketplace` can now give as a repo (`-Team` and `-Repo` on Windows). A new
  agent is asked whether it will use or develop the plugin, and then where the plugin comes from:
  the usual source, a source the machine's agents already use, or another one. On the develop path
  it asks only where the clone or fork is (and agentlayer's, for a team plugin that runs on a clone
  of it), and shows no git commands.
- Check my agents holds each agent to the plugin it installed: a team plugin's agentlayer copy and
  packages, and no second agentlayer copy beside either. When a team plugin is turned off, its card
  shows the line that turns it back on.
- `browser_flows` runs the flows a team's plugin ships in its `extensions/flows/`. They are found
  after the home's own flows and before the built-in ones. A flow's secrets still come only from
  the home. Only Claude Code lists enabled plugins, so other hosts find a team's flows only when
  Claude Code has that plugin on for the home.
- `github_sweep` returns the checks failing on each of the operator's own open PRs. The heartbeat
  counts those PRs, and a newly failing one moves the look's fingerprint; the GitHub sweep lists one
  as a first move.
- The self-review counts rules that have graduated, with their violations since then. It also
  counts retry loops (a tool that failed twice in a row and was called a third time) and routes a
  recurring one to a tool-gap plan. The brain pass checks a line by what would make it false, not
  by its age, and can point a fast-changing value at its source.

### Changed
- A home's browser flows, each flow's `.env` included, live in `extensions/flows/<flow>/` instead of
  `scripts/browser/<flow>/`, so a home and a team plugin keep what extends the agent in one
  folder. `scripts/` keeps the home's other scripts. A seed bundle carries flows from
  `extensions/flows/`. A bundle made before 1.3.0 imports as written, so its flows land in
  `scripts/browser/`, which is no longer read, and are moved by hand.
- Sync saves a home's `extensions/` in its history, so a new skill extension no longer sits
  uncommitted. `.env` files stay ignored.
- A PR review and the sweep read CI from the PR's head commit, and pull logs only for a failing job.
- Every installer question has one look, a numbered one lines its options up with a detail column,
  and `q` quits from any numbered question. The private-marketplace hint names the two `gh` commands that store Git
  credentials.
- The manual is 28,968 bytes, up from 28,865.

### Fixed
- `github_pr_checks` works with a fine-grained token, which GitHub never gives check runs. It reads
  the head commit's Actions jobs and commit statuses instead, and notes that a check posted by
  another GitHub App can't be listed this way.
- A heartbeat look's Read, Grep and Glob stay in the home, the plugin and the look's own session
  folder. A search across a code tree is refused at once with the reason, where it used to run
  until the search timed out.
- A diagram label too faint to read on its node's fill (under 4.5:1 contrast) turns black or white,
  whichever reads, on the PR report, explainer and research pages.

### Upgrade
- `script: required` — run skills/upgrade/scripts/1.3.0.ts: moves the home's browser flows, each
  flow's `.env` included, from `scripts/browser/` to `extensions/flows/`, then removes the emptied
  `scripts/browser/`. A file whose destination already holds something different stays where it is
  and is reported. A home without `scripts/browser/` is untouched. Until it runs, the home's own
  flows are not found.
- `template/AGENTS.md: mandatory` — the Knowledge Structure tree adds `extensions/flows/` and
  drops the browser-flows note from `scripts/`.

## [1.2.9] - 2026-12-02

The installer knows a machine that already has agents: it offers to check them or set up a new one,
and ends with a table of what it found.

### Changed
- With agents already in the agents folder, the installer's menu says what each choice does:
  Check my agents (Enter), or Set up a new agent, which asks for a name that isn't taken yet. It no
  longer checks them and then tells you to rerun with `--name`.
- The checklist covers the machine only. Agents are checked quietly (a broken one still gets its fix
  card), and the run ends in a table: folder, plugin version, billing (token or login) and the start
  command, plus a line for any home behind its plugin. The Windows installer matches.

### Upgrade
None — code-only, no bun install or HOME changes.

## [1.2.8] - 2026-12-02

The heartbeat's look sees every repo the home watches and spends less to look, and it stops
tripping over sleep, idle sessions and its own scout's guard.

### Changed
- A heartbeat look sweeps GitHub once: the brief counts what waits in each watched repo (numbers
  only, never GitHub text), the look sweeps only the repos with something waiting, and the check
  after the look reuses the brief's result instead of sweeping again.
- The look's brief states when the last full sync ran, so the look no longer hunts for it.

### Fixed
- The heartbeat watches every configured repo plus each project's `issues_repo`, where it swept
  only the first configured repo, so an issue in a project's issues repo now wakes a look.
- A wake from sleep runs one late look, not two, and no longer notes a look that never came.
- The idle check reads a transcript's newest turn, not its file time, so a session title or mode
  change no longer counts as activity.
- The scout can save a note that names a working folder; its email and private-name guard checks
  every other call and fails closed for web tools added later.
- Heartbeat agents name their MCP tools in full, so the scout's notes land, and the brain refresh
  is told never to change directory.
- `web_read` reports a host that resolves to no address as not found, instead of refusing it as a
  local-network host.

### Upgrade
None — code-only, no bun install or HOME changes.

## [1.2.7] - 2026-12-01

The heartbeat offers one brain cleanup at a time, and init and configure-skills load only the part
a run reaches.

### Added
- Each heartbeat look runs the self-review brain audit and offers the single worst item as a tidy
  proposal: a loaded line about finished work, a broken pin, a line said twice, a heartbeat report
  in memory, or a long-dormant task. It uses only room left after real work, and never more than one
  waits. Starting it runs self-review's new tidy playbook: check the item, ask one question, apply
  the answer. A tidy card only removes, closes, rewrites or confirms; it never adds a rule or a line.

### Changed
- configure-skills keeps the status table, helpers and notes in its SKILL.md; each pack's setup and
  removal live in their own playbook, and the pack registry names that file.
- init keeps its step index in SKILL.md; each phase (preflight, the agent, you, the scaffold,
  settings, Codex, Antigravity, confirmation) loads when the run reaches it. Step numbers are
  unchanged.
- The README states its counts as floors (35+ skills, 100+ playbooks, 80+ tools), and its test fails
  only when a real count drops below one.

### Fixed
- init and configure-skills say API keys go to the secret store, not `settings.local.json`, and
  drop notes that contradicted their own walks.
- Pointers in init, configure-skills, seed, release and upgrade that led to steps or sections that
  no longer exist now land where they say.

### Upgrade
None — code-only, no bun install or HOME changes.

## [1.2.6] - 2026-11-30

The session radar and find-session see every host, and a PR review page shows what is already on
GitHub and where each comment goes.

### Added
- The session radar (checkpoint all, the dashboard, the briefing and sync) lists Codex and
  Antigravity sessions beside Claude Code's, each with its host and the command that resumes it.
  Antigravity's cards carry no title or branch, since its sessions record neither.
- find-session searches Codex and Antigravity sessions by their turns and hands back the resume
  command for whichever host ran the session, brain hits included. With no time window, those two
  hosts are searched back 60 days and the output says so.
- A PR review page marks each finding pending, posted or stale on GitHub: `pr-report.ts sync`
  matches your comments to findings, folds the ones already posted behind a badge, and filters
  what is left to paste.
- On a single PR, each comment box names where its comment goes: the file, line and side, a reply
  on the reviewer's thread, or a new comment on the Conversation tab.
- A session block's header ends with what saved it (session end, pre-compact, turn end, the
  waiting list, or queued behind a held lock), so a missing session can be traced to its route.

### Changed
- The radar reads Claude Code sessions through capture's own parser: the heartbeat's runs and an
  ask's exchange never reach a card, and a prompt made of several text blocks is one turn, as
  capture keeps it.
- A Codex or Antigravity session file the reader can't read is warned about once per host and
  reason, in stderr and the home's log, instead of dropped silently.
- The plugin's description in every host's directory opens with "Change models. Keep the brain."
  and says the memory stays in files on your computer while what a session reads goes to your model
  provider, replacing "All data stays local".

### Fixed
- A heartbeat tab no longer shows on the session radar as a session waiting on you.
- find-session no longer crashes on an Antigravity conversation folder with no transcript yet.

### Upgrade
None — code-only, no bun install or HOME changes.

## [1.2.5] - 2026-11-30

A project's folder one click away in the cmux sidebar, a corrected PR description on the replies
page, and short Antigravity conversations saved sooner.

### Added
- A project card in the cmux sidebar has a folder button beside its chevron that opens the
  project's folder without folding the card, and an open card draws a divider between its links and
  its tasks.
- When the fixes in a PR replies run leave a sentence of the PR description untrue, the replies
  page shows the corrected description to copy above the threads, so it is applied before the
  replies that mention it are pasted.

### Fixed
- A short Antigravity conversation is saved by the next session start or end on any host. Before,
  a session started within ten minutes of leaving Antigravity saved nothing until the one after it.

### Upgrade
None — code-only, no bun install or HOME changes.

## [1.2.4] - 2026-11-29

Research a question properly or ask a quick one, the heartbeat's looks run in agents of their own,
and project pages share the dashboard's look.

### Added
- A `research` skill: one question split into generic sub-questions, read in parallel by
  quarantined `researcher` agents (no home context, web tools only, pages treated as data), gaps
  filled in up to three rounds, and every claim re-read against its source by a verifier. The answer
  lands as a designed HTML page beside a card in `reports/research/`. Before any reader starts, the
  brief and the verifier's claim list are refused if they carry an email, a long number, a secret, a
  task id or a private name, and the personal "what this means for you" section is written last,
  from the verified answer. The page check refuses anything that runs or loads from the web, a cite
  that leads nowhere, an uncited source, or a single palette, and the page ships with a content
  policy. Research needs the Browser pack.
- An `ask` skill, run as `/ask <question>`: a cited answer in five lines or fewer, with follow-ups
  to pick from. The brain keeps none of it unless you say "keep this"; a session that opens with an
  ask is a throwaway thread. Antigravity still saves an ask's exchange, and says so.
- A `web_read` tool in the Browser pack: one public http(s) page or PDF read back as untrusted text,
  with nothing saved. It refuses file paths, this machine and its local network, including a
  redirect or a name that lands there. The research reader, the heartbeat's scout and `ask` read the
  web through it alone.
- `browser_markdown` reads PDFs (a `.pdf` link or a link that downloads one, through `pdftotext`)
  and pages that never stop loading.
- New proposals are announced in the heartbeat's cmux tab.
- `hosts status` has a Plugin agents row: Codex can't ship plugin agents, and Antigravity loads them
  without a shell, so a review's or research's rules travel in each agent's brief there.

### Changed
- The heartbeat's looks, brain refreshes and scouting runs each run in an agent on the session's
  model, so the heartbeat's tab takes no turn and its context never grows. A look whose inputs are
  unchanged since the last one is skipped with no model call, and a brain refresh runs only when
  something is waiting to compile.
- A project's pages share the dashboard's house style: the finances page and a project's attention
  page take its palette, sidebar and page shape, a project's `dashboard.html` gets a Dashboard link
  on its card and in the cmux sidebar, opens in the dashboard's own tab, and its wordmark leads back.
- The finances Tax tab is part of the page instead of a framed document, and an entity keeps one
  colour everywhere.
- Explainer pages get the research page's check and a content policy of their own.
- Review agents carry their hard rules on every host, and Antigravity reviews run on a subagent
  that can use a shell.
- The manual is 28,865 bytes, up from 28,846.

### Fixed
- The heartbeat keeps its place across a `/clear`; before, quiet looks rang cmux's notification and
  the band went away after its first clear.
- A re-review with no new commits no longer asks a question with no real choice, and runs the
  outcome probes when the last review had none.
- A prompt after an unsaved run has replied is always the operator's and is kept, whatever it
  starts with.

### Upgrade
- `template/AGENTS.md: mandatory` — the reporting-skills routing row adds research and
  `reports/research/`.
- `settings: mandatory` — add `Skill(agentlayer:research)` to `permissions.allow`; in a home with
  the Browser pack, add `mcp__plugin_agentlayer_agent__web_read` too.

## [1.2.3] - 2026-11-27

A code review now runs what a change claims as well as reading it, and the finances page opens on
where the money goes.

### Added
- The review's outcome lane: a clean-room agent gets the PR's description, its acceptance criteria
  and its public interface, never the diff. It writes probes in the repo's own test style and runs
  them on the head, and also on the merge base when a claim says the change fixes or keeps a
  behaviour. A failing probe becomes a candidate finding that its verifier re-runs. The report
  draws an Outcome section above the findings, and the verdict needs both the probes and the reading.
- A review of a teammate's PR offers to send its probes as a tests PR into the author's branch. The
  tests PR opens as a draft while any probe fails, and a fork PR gets the probes as reproducers
  instead. Re-reviews re-run the last review's probes at the new head, and replies on your own PR
  settle a reviewer's claim about behaviour with a probe.
- In adversarial-review, the reviewer writes probes from the brief's claims before it reads the
  diff. Verify re-runs a failing probe, and a probe that pinned a confirmed finding carries into the
  next brief.
- A twenty-fourth engineering principle, judge the meal and its ingredients: probes prove what a
  change does, the reading judges how it's built, and neither stands in for the other.
- A small review size for PRs under 60 production lines with no risk file. One agent walks every
  lane's checklist by name, but the outcome agent and an independent verifier for each serious
  candidate still run.
- The finances `pdf.ts` reads statements that have a column header, through a layout saved in the
  home's importers folder. `--draft` proposes a layout from the header, and charge columns (a fee or
  a tax) count as money going out. The skill ships one generic template and no bank's layout.
- Finances rules can be held to one entity or one account. `rules.ts drop` retracts suggestions, and
  Categorise gains "Approve all", undone in one step.
- An account marked `balances: false` counts toward spending only. It stays out of the "adds up"
  check and is labelled as such on the Accounts tab.

### Changed
- Review agents run as `agentlayer:pr-reviewer`, a plugin agent that loads none of the home's
  instructions. It carries a review's hard rules in its own body, so each agent starts from a small
  context instead of the whole home. It needs Claude Code 2.1.271 or later; on an older host or
  another CLI the review falls back to a general-purpose agent and says so.
- Review agents batch their reads, a defect several lanes found is verified once, and lanes and
  verifiers share one brief file instead of each getting a full copy of the prompt.
- A review's size follows its rules, never cost: a PR that touches a risk file gets the full review
  unless the operator asks for less, a self-review is sized like a teammate's PR, and the report
  script refuses a review that shrank itself.
- The finances page opens on where the money goes. The old overview moves to an Accounts tab, Checks
  becomes Health, and old `#spending` and `#checks` links redirect. Individuals come first, then
  companies by name, and each entity keeps one colour across tabs. A newer rule suggestion replaces
  an unconfirmed one, never an approved one, and existing rule keys are unchanged.
- The manual is 28,846 bytes, up from 28,810.

### Fixed
- The Tax tab reads as part of the finances page: one entity switch, the page's theme, and a frame
  that grows to fit its content instead of scrolling inside a box.
- The one-line installer hands its guide the terminal's own device instead of `/dev/tty`, so a
  `claude` command run from the shell the guide opens no longer crashes on macOS.

### Upgrade
- `template/AGENTS.md: mandatory` — the Principles list adds "judge the meal and its ingredients".

## [1.2.2] - 2026-11-26

Antigravity knows when it isn't in an agent home, and `hosts status` names every host gap.

### Added
- `hosts status` has two new rows: **Banner shown** (Antigravity relays the banner in its first
  reply, since it can't show it) and **Question prompt** (Codex asks in chat, without its question
  card, outside Plan mode and for a multi-select question).

### Changed
- Antigravity loads the plugin in every folder. Outside an agent home, its session start now tells
  the model the plugin's skills and tools work only inside a home, so it answers without them and,
  asked for one, says to start Antigravity in the home folder. Init's Antigravity note says the same.
- `hosts status` reads partly where a host has a gap: Agent tools for Codex and Antigravity (the
  agent's own tools run unless the home asks about or denies them), Capture for Antigravity (no
  session-end event, so the hooks save every ten turns and the next session start saves the rest),
  and Home rules for Codex (its allowed network domains need Codex's experimental network proxy).

### Upgrade
- None — code-only, no bun install or HOME changes.

## [1.2.1] - 2026-11-26

Antigravity stops asking about the agent's own tools, and cmux gets a button for each host.

### Added
- `cmux settings --host=codex,antigravity` recommends a toolbar button for each host beside the
  Claude Code one: OpenAI Codex runs `codex`, Antigravity runs `agy`. A missing button lands in its
  place in your tab bar rather than at the end. Init's Codex and Antigravity steps, and configure's
  walks for them, offer the button when the session runs inside cmux; the cmux pack's own walk adds
  it for each host already set up.

### Changed
- In Antigravity, the agent's own tools run unless the home's `permissions.ask` or `deny` names
  them, as in Codex. A skill reaching for a tool of a pack not set up yet no longer prompts. Another
  MCP server's tools still need an allow rule.
- Antigravity can't show the session banner, so the first reply now opens with all of it, word for
  word, in a text block. In Codex, a `Session context` heading takes the row beside Codex's own hook
  label, so the banner's lines start together below it.

### Fixed
- Antigravity no longer asks each time it reads a tool's schema before calling the tool. Reads and
  searches in its schema folder count as the host's own; a write there still asks.
- The upgrade's required-hosts test holds on a machine whose Antigravity manifest names the checkout.

### Upgrade
None — code-only, no bun install or HOME changes.

## [1.2.0] - 2026-11-25

Antigravity is the third host, tax becomes part of a finances skill, and the packs are one numbered
table that starts from what the home already has.

### Added
- Antigravity (`agy`) is a third host. It loads the plugin in place from the checkout as a plugin of
  its own: the skills, an always-on rule with their glossary, the hooks and the MCP server, which
  learns its home from the session's folder (`--home-from-roots`). A `policy` hook applies the home's
  Claude rules to every Antigravity tool, asks through Antigravity's own prompt where Claude Code
  would ask, and has file tools ask before leaving the home's folders. Antigravity has no session-end
  event, so each conversation is recorded as it runs and saved at the next session start. Init and
  upgrade write a paste-ready note for the two user-level files Antigravity reads; neither is edited
  for you. Windows is offered and labelled unverified.
- `hosts status` in the CLI shows every host the plugin runs in, what each can do, and what's left
  to finish its wiring.
- The `finances` skill: bank, card and platform statements imported and proven against their own
  balances (a statement that doesn't add up is refused), receipts filed and matched to the line they
  paid for, and a finances page built from the imported lines: where the money goes by week, month
  or year, cash flow, bills, the director balance, charity and checks, with a Hide amounts switch.
  Categories learn: rules live in the finances project's `RULES.md`, the agent suggests and the
  operator approves, and edits made on the page paste back into a session. Sync nudges an import when
  the inbox has files, files what the page raises as tasks, and keeps the page current. `capture`
  takes `kind: finance` with a file and copies it byte for byte into the inbox.
- Currencies: each entity profile pins the currency it pays tax or is registered in, and each account
  keeps its own, so statements import in any currency. The page's summaries (overview, cash flow,
  where it goes, bills, the director balance, charity) switch between the entity's currency and USD
  at each month's central-bank rate, fetched from Frankfurter with no key (only currency codes and
  dates leave the machine) into `data/rates.csv`; transaction lines stay as the bank wrote them. Tax
  rules ship for Malaysia so far, and entities elsewhere get statements and the page without a tax
  view.
- `packs_status`: every optional pack, its group and blurb, and whether this home has it (`new`,
  `partial` with what's missing, or `ready`). It reads settings, `.mcp.json`, home files and the
  secret store's key names, never a value. One registry in the code now holds all sixteen packs.

### Changed
- The `tax` skill folds into `finances` as its tax playbook, with a new playbook for reviewing an
  accountant's management accounts and general ledger. The tax engine counts only tasks labelled
  `tax`, so other finances tasks stay off the tax calendar.
- configure-skills opens with what the home has: install something new, finish or change what's set
  up, or remove a pack, each from one numbered table per group (reply with numbers, a group, or
  `recommended`). A half-done pack resumes at what's missing. Finances is a pack, and so are Codex
  and Antigravity: each shows in the Code group when its CLI is installed, and picking it wires the
  host as init does. Init's pack step is the same table, without the two hosts it has just asked
  about.
- Codex: the home's own Codex sessions send no usage analytics and no `/feedback` uploads, and init
  asks about Codex only when Codex is installed.
- find-session names the host each session ran in and offers `claude --resume` only inside Claude
  Code. From any other host it loads the session's notes from the brain, so work started in one
  host continues in another. `hosts status` no longer lists find-session as Claude Code only.
- The cmux sidebar reads in light mode as well as dark, with one palette for both, and the Needs you
  and Inbox cards are tinted (cmux-custom-manager `b135877`).

### Fixed
- A settings file that exists but can't be read is an error naming the file; only a missing file
  reads as empty.
- A capture hook whose payload can't be read ends quietly on every host.
- On Windows, the version checks for Claude Code, Codex and `agy` run through a shell, so npm's
  `.cmd` shims are found.
- On Windows, the shell guard reads a command with PowerShell's quoting, where a backslash separates
  path parts rather than escaping. The guard serves Codex on Windows too.
- A code folder reached through a link inside the home stays in Codex's workspace roots.
- Codex setup handles an empty inline table (`tui = {}`, `skills = {}`) in the home's config.

### Upgrade
- `script: required` — run skills/upgrade/scripts/1.2.0.ts: moves `projects/tax/` into
  `projects/finances/`. Profiles, closes, estimates and reviews keep their place; the ledger,
  receipts and inbox go under `projects/finances/data/`, which the home's `.gitignore` keeps out of
  history (reconciled with the template first). Tax tasks are renumbered into the finances prefix,
  gain the `tax` label, and every task file that names an old id is rewritten; the old-to-new id map
  is appended to the finances README. A file whose destination already holds something different
  stays where it is and is reported. A home without `projects/tax/` is untouched.
- `settings: mandatory` — add `mcp__plugin_agentlayer_agent__packs_status` to `permissions.allow`.
  `Skill(agentlayer:tax)` becomes `Skill(agentlayer:finances)` where it sits.
- `deps: required` — `cmux-custom-manager` moves to `b135877`; run `bun install` in the plugin root.
- `settings: optional` — add `api.frankfurter.dev` to `sandbox.network.allowedDomains`, so the
  finances page can fetch exchange rates for its USD view.
- `manual: optional` — finances only: add `currency:` (such as `MYR`) to each profile in
  `projects/finances/entities/`. An import into an entity without one is refused until it's added,
  so a currency guessed from the country is never saved.
- `manual: optional` — Antigravity only: when `agy` 1.5.16 or later is installed
  (`agy update`), paste the note the upgrade writes to `.state/updates/antigravity-user-config.md`
  into `~/.gemini/config/plugins.json` and `~/.gemini/antigravity-cli/settings.json`, then start
  `agy` from the home.

## [1.1.0] - 2026-11-24

Less loads into every session, and the brain's upkeep is measured instead of guessed.

### Added
- The session banner says how much loads into every session for the host it runs on, in one line
  over the list of what the start hook adds: "121.1KB of home files and 7.7KB added today:". Over
  the 100 KB budget, the log (not the banner) names the three largest files; the status screen and
  the dashboard weigh the same total.
- The compile records the operator's corrections from the session logs: each quoted with one line
  of scope, keyed on its session, and never appended twice.
- Self-review scripts: `rule-compliance.ts` counts corrections per 1,000 replies and two shell
  habits per week from a home's transcripts; `replay.ts` asks one prompt of the manual at two git
  refs and scores the answers blind; `feedback-digest.ts` reads the feedback log by code, so a
  rules pass reads a few KB of it instead of all of it.
- The brain audit reads every file a session loads and finds lines said twice, lines naming only
  closed tasks, and rules buried in their incidents, plus memory lines that only report a heartbeat
  look or refresh. A lead the operator kept stays quiet while its text is unchanged.
- A release's Upgrade block can name a skill the upgrade runs before its closing sync
  (`skill: required`), or right after the restart when it ends on one.

### Changed
- The manual is 28,810 bytes, down from 35,363. "Engineering the Codebase" (the plugin's own
  contributor rules) is gone, and the folder tree, the principles and the worktree section are
  shorter. On a correction the agent fixes the work and writes no lesson mid-task; the compile
  records the correction.
- The always-on Xcode rule is 5,462 bytes, down from 13,253. It keeps the toolchain routing,
  headless recovery and the ground rules; previews, the oldest-OS launch check, what to do after an
  Xcode update and Apple's skills move to `xcode-project.md`, now scoped to Swift sources too.
- TASKS.md lists the P0 and P1 tasks, what is blocked or overdue, and one line of counts per
  project; the full Active list, the stale ids and Recently Closed leave it (30.6 KB to 10.7 KB on a
  home with 96 open tasks). The flywheel takes its queue from `task_query`.
- Memory budgets: Recent Decisions covers a week (15 one-line bullets, 5 KB); a new Learning is one
  line of at most 250 characters, and a longer one is kept word for word until self-review splits
  it; a knowledge index entry is one line of at most 200 characters, and the compile shortens up
  to ten long ones a run after moving what they say into the article. Lint checks every memory
  section and the index.
- Self-review's rules pass ranks what it prunes by harm (wrong, said twice, narrative, low value,
  then size), takes one yes for the items its scripts settled, proposes up to three retirements a
  sitting, holds additions to the budget, and opens its report with a scorecard. Sync also offers
  it seven days after the last rules pass, once a home has had one, when the loaded files and the
  memory hold 5 or more such lines the operator hasn't kept, or the home is over its budget. That
  check reads only those files, never the session logs.
- Codex: the Codex setup writes `project_doc_max_bytes = 65536` into a home's `.codex/config.toml`
  when the key is absent, and the upgrade reruns that setup in a home that uses Codex. Codex reads
  only the first 32,768 bytes of `AGENTS.md` by default: a session in a home whose manual was 36,999
  bytes lost its last 4 KB, and Codex logged the cut. Whether Codex honours the key from a home's own
  config, rather than the user's, is not yet confirmed.
- A release entry gives the before and after size of an always-loaded template it changes.

### Fixed
- The heartbeat's own runs no longer reach the brain. Every look and brain refresh was captured like
  a working session (each with the whole proposals skill), compiled into daily memory as "proposal
  looks: nothing new worth proposing", and, when the heartbeat ran last, injected into the next
  session as its last-session memory. Capture now knows them from Claude Code's own record of who
  started each prompt and what it ran, whatever the run's wording, and drops them; a prompt
  queued as the operator's words or a button they pressed is kept. Which runs are background is one
  list the heartbeat also issues them from. Session logs already on disk are filtered by the same
  list before the compile and the session tail read them.
- Heartbeat: a look that starts late (a timer firing in a brief wake of a sleeping Mac) waits two
  minutes for the machine to stay awake, and a re-arm in that wait no longer drops it; an idle home
  gets no wake, a due brain refresh included; a brain refresh that never finished is retried once
  at the next look, and a `/clear` no longer resets that. A late look is marked in the CLI log.
- Capture: one stopped between its append and its index save is not written twice. A capture now
  saves its block as pending before appending, and a block cut short mid-append is trimmed before
  it is written again.
- Feedback: two copies of one keyed entry captured at once are appended once; a reply quoting a
  role label at the start of a line no longer reads as an operator turn; a capture cut inside a
  multi-byte character of its header is trimmed.
- An `@-import` naming a folder no longer aborts the banner's weight and the dashboard rebuild.
- One sync, brain refresh or compile runs in a home at a time. Two at once (a sync started twice by
  accident, or the heartbeat's refresh coming up during a sync) compiled the same session into
  memory twice. Sync and `knowledge-compile` now take a lock (`.state/sync.lock`) at their start
  and free it at their end; a second run asks the operator to wait or take over, the heartbeat
  skips its refresh while the lock is held, and a run with no progress for an hour loses the lock,
  so one that stopped never blocks the next.

### Upgrade
- `script: required` — run skills/upgrade/scripts/1.1.0.ts: removes "Engineering the Codebase" from
  `AGENTS.md` when unedited, and replaces the Xcode pack's two rule files together when both are
  the shipped copies. Anything you edited is left as it is and put to you. It also takes out of the
  daily memory files the bullets that only report a heartbeat look or brain refresh, and a section
  they leave empty; a bullet with code or a commit in backticks stays, and every removed line is
  in its report.
- `template/AGENTS.md: mandatory` — the trimmed manual and the new correction rule.
- `manual: optional` — Xcode pack only: if the upgrade reports your `xcode.md` or
  `xcode-project.md` as edited, merge them with the plugin's `templates/rules/` copies by hand.
- `manual: optional` — If a session is your heartbeat, restart it and run `/heartbeat` there: the
  late-look and retry fixes run only in a session started on 1.1.0.
- `skill: required` — self-review, before the sync: the first quality-first sitting. Its verified
  list includes the heartbeat looks and refreshes still in the memory index, cleared with one yes.

## [1.0.11] - 2026-11-23

The cmux sidebar is one page, and a heartbeat look that changed nothing stays quiet.

### Changed
- The cmux sidebar is one page: the cmux Manager's header and tallies over four tabs, Sessions,
  Projects, Reports and Recent, each for the agent of the selected workspace (cmux-custom-manager
  0.5.0). The Manager/Agents switch and the agent chips are gone. INBOX sits on Sessions, whose
  search row carries the dashboard, roadmap and Finder buttons; a switch beside the Projects search
  shows the goals. The sidebar opens on Sessions.

### Removed
- `cmux sidebar order`: it ordered the agent chips, which the sidebar no longer has.

### Fixed
- A heartbeat look that adds or retires no proposal and sends no note ends without cmux's done
  notification or its waiting-for-input reminder. A look that changed something, and every turn you
  type, ends as before.
- `remove_worktree` (and `worktree remove`) no longer asks for `force` when the branch's commits are
  already on a local `dev`, `develop`, `main` or `master`, such as a branch fast-forwarded into an
  unpushed local `main`.

### Upgrade
- `deps: required` — `cmux-custom-manager` moves to `2ec4672` (0.5.0); run `bun install` in the
  plugin root.
- `manual: optional` — If a session is your heartbeat, restart it and run `/heartbeat` there: the
  quiet look runs only in a session started on 1.0.11. The sidebar takes its new layout at the next
  dashboard refresh or sync.

## [1.0.10] - 2026-11-23

The heartbeat sends notes as well as proposals, both land in one INBOX, and each host gets the plugin in its own terms.

### Added
- Notes: short findings the agent checked, each with one next step, at most three a day. The
  heartbeat scouts after each brain refresh, one lens a run, each in an agent of its own so the
  heartbeat's tab is never cleared for it: a home lens (the brain against itself, what waits on you)
  reads the home and reaches no web; a web lens runs in a separate scout on Sonnet that sees only
  `knowledge/public.md`, the facts you approved for web searches, and no `CLAUDE.md`; it reads what
  is current from each product's own store listing or changelog, so the list needs no update on a
  release (the code refuses a version number in a fact). No model can
  start either agent, and the scout's searches can't carry an email address or the home's private
  folder names. Scouting is off until you approve that list (`AGENT_NOTES_SCOUT=true`).
- `note_add`, in the always-on core: refuses past the day's cap, a source noted in the last two
  weeks or one you dismissed, and a note with no source (a URL or a home file). Every note lands in
  `reports/notes/`; with the heartbeat in a cmux tab it also posts a desktop notification that opens
  that tab (a plain macOS notification without one). `AGENT_NOTES_DELIVER` (adapter names,
  comma-separated) narrows where else notes go.
- A Notes walk in `configure-skills`, offered by init: drafts `knowledge/public.md` from the home,
  leaves out anything not already public, writes it on your yes, checks what the code keeps with
  `notes public`, then turns scouting on. The compile never writes that file.
- `/heartbeat scout` runs one scouting pass now, in the heartbeat's tab. Binding a heartbeat and
  `/heartbeat status` say how to turn notes on while they're off, or how to add the web while only
  the home is scouted.
- The cmux sidebar's INBOX: proposals and notes in one section, scoped to the workspace's agent,
  folded by default, each card led by a Proposal or Note badge and reading what, why now, limits.
- A Recent section on the sidebar's Agents tab: the home's 40 newest changed files from the last
  30 days, by day, with a search; a file this conversation writes shows within seconds. Finder
  buttons open the home's folders.
- The CLI's `heartbeat` (`status`, `bind`, `release`, `off`), `messages decide`, `notes list`,
  `notes brief` (hands out a scouting run) and `notes public` (what the code keeps of `public.md`).

### Changed
- One `/message <start|later|dismiss> <id>` decides a proposal or a note; Skip is Dismiss everywhere.
  `messages decide` replaces `proposals decide`, and `heartbeat bind|release|off` replaces
  `proposals heartbeat`. A heartbeat bound on 1.0.9 carries over on its own.
- The heartbeat is its own domain and mod (`mods/heartbeat`). Start on any message opens where the
  work fits, else the focused workspace when it isn't another agent's, else the agent's own.
- What differs between Claude Code and Codex lives in one adapter per host, with one session start
  for every host. Codex reads the skills' Claude Code terms (tool names, the question tool,
  subagents, `/agentlayer:<name>`) through a glossary in its session start, and runs skill scripts
  from the checkout its hooks run from.
- `upgrade` flags a Codex copy of the plugin older than the plugin (`stale-copy`), with the commands
  that refresh it.
- Captures queued while another capture ran are written at the next session start on Claude Code
  too, as on Codex.
- `home_history` regenerates the Codex wiring only for a home wired for Codex (`.codex/hooks.json`),
  not one that holds only a `.codex/config.toml`.
- The tasks summary rides the folded Tasks card; the Discuss sparkles are yellow.
- The shell guard refuses a command that writes to an inline `$(mktemp …)` (a redirect, `tee`, a
  copy's target): the path is never kept, so nothing can read what was written without running it
  again. A path held in a variable first (`O=$(mktemp …) && … > "$O"`) still runs.
- The manual's Workflow rules add: read a default branch's protection rules before handing over a
  push; "isolated" and "survives a clear or restart" are claims that need a probe; a merge-based PR
  stack commits and merges up after its gate; a claim about a code path starts at every entry that
  reaches it; a brief to another agent restates its hard rules; read the code and its history before
  calling something broken. Production data stays at its host unless you agree otherwise, a new
  section covers docs the team reads, and a diff touching auth, regulatory logic or money keeps its
  safety checks easy to see.

### Fixed
- A bare `/heartbeat` in the heartbeat's own tab reports its status instead of rebinding at 55m.
- A `/clear` no longer makes the tab forget it is the heartbeat.
- The heartbeat's two clocks restart each other when the host ends one, so looks no longer stop
  overnight in a live session; a look that found nothing draws the quiet mark however its line ends.
- A prompt that starts with `-` can never become a flag; a note's Start opens on what the card
  showed, under a drafts-only line the code adds, never on a prompt the scout wrote.
- A killed or slow capture drain no longer loses or replays the queued captures.
- Session start no longer prints git's "not a git repository" when the knowledge folder isn't one.
- A day with no report yet, or a home with no session in the last week, shows as empty (○) at session
  start and on the dashboard instead of missing, so it no longer logs the session start as a warning.
- `TASKS.md`'s Recently Closed keeps the tasks sync archived, so it no longer empties at every sync.
- A per-session context that fails to build costs only that context: the banner says so and the
  session starts with the rest, where Claude Code used to get an empty start. The setup banners are
  plain text outside a terminal.
- A Codex question no longer disappears: Codex asks in chat unless it is in Plan mode.
- A team plugin's skills under Codex keep their own `${CLAUDE_PLUGIN_ROOT}`.
- A helpdesk profile's `## Pulse` can post its private notes without asking, as a workflow can.
- Skills no longer look for an `extensions/` folder the home doesn't have when session start listed
  none (an `ls` that failed on every heartbeat bind), and the manual says so too, so a Codex session
  no longer searches for one before running a skill.
- A `bun test` started outside the plugin checkout, which never loads the test preload, stops at its
  first home read instead of resolving a real home (and loading its secrets).

### Upgrade
- `settings: mandatory` — add `mcp__plugin_agentlayer_agent__note_add` to `permissions.allow` in
  `settings.json`.
- `template/AGENTS.md: mandatory` — the tree's `extensions/skills/` line says extensions are listed at
  session start only when the home has any, so none listed means none to look for; the Workflow,
  "Ask first", Code quality and new "Docs the team reads" rules listed under Changed.
- `manual: required` — If a session is your heartbeat, restart it and run `/heartbeat` there: the
  heartbeat's new mod (notes, the INBOX's actions, the fixes above) runs only in a session started
  on 1.0.10, and a restarted session is the heartbeat again only after `/heartbeat`.
- `manual: optional` — Notes stay off until you approve the public facts the web scout may search
  with: run `/agentlayer:configure-skills` → Notes. Without it the heartbeat keeps proposing as
  before.
- `manual: optional` — Renamed: `proposals decide` → `messages decide`, `proposals heartbeat` →
  `heartbeat bind|release|off`, `/proposal` → `/message`, `skip` → `dismiss`. A heartbeat bound on
  1.0.9 carries over; only your own scripts or aliases need the new names.

## [1.0.9] - 2026-11-21

The heartbeat shows what it is doing, keeps the best five proposals instead of stopping at five, and keeps the brain fresh between syncs.

### Added
- A band above the heartbeat's prompt: what it is doing now (looking for proposals, refreshing the
  brain) or a countdown to the next look, yellow when a look is overdue; the interval, the
  proposals showing and the brain's age; and the last three ticks, each with a mark (✓ proposed,
  · nothing new, ↻ refreshed, – skipped, ✗ stopped), repeated skips folded into one line.
- A brain refresh, `/agentlayer:sync brain`: sync's maintenance steps (snapshot, code, compile, lint,
  prune, links, the flywheel, the dashboard and sidebar, history) with none of its questions,
  briefings or reviews. The heartbeat runs one when six hours have passed since the last sync or
  refresh and a session has written since, clearing its conversation first; `/heartbeat now` runs
  one when it is due. It stamps its own watermark, so the full sync's nudge keeps nudging.
- Sessions the sidebar opens (Discuss on a task or goal, a proposal's Start, Start heartbeat) land in
  the agent's own workspace that fits the work, selected and focused: one the heartbeat named for
  the proposal, the work's folder, a project's name, or the kind of work in the title. With no fit,
  they open in the agent's own workspace, never another agent's.
- `list_sessions.ts --brief`: one line per session (id, age, branch, topic, latest ask).

### Changed
- The heartbeat looks whether or not five proposals show. `proposal_add` takes `retire` (with an
  optional `for`) to withdraw cards a stronger candidate outranks, a live session already covers, or
  that no longer hold, in the same write as the adds; a card retired for a replacement that is
  refused stays. Every look gathers candidates, leaves out work a session started in the last six
  hours, names each proposal's folder and workspace, and ends on one line.
- After each look or refresh the heartbeat rebuilds the dashboard and the cmux sidebar.
- The sync tracker draws a brain refresh's own nine phases under its name, keeps it out of the
  full-sync history, and clears it when it ends.
- The sidebar's Discuss sparkles are no longer dimmed.
- To show you a file, the agent puts its absolute path in the reply, which the terminal makes a link
  you Cmd-click (Ctrl-click off macOS) to open in your default app, instead of handing you an
  `! open` command.

### Fixed
- Leaving the heartbeat's session (exit, logout, a closed tab) gives the heartbeat up, so the next
  `/heartbeat` no longer reports taking over from a session that is gone; after a crash it says it
  replaced an earlier heartbeat that stops at its next tick if still open.
- A proposal's publish read the last saved work model, so it could put an old tasks summary back on
  the sidebar; it now scans the task files.
- `/heartbeat now` checks the live owner before clearing, and a refresh that fails before it stamps
  isn't retried until its window passes.
- A word typed after a `/proposal` decision is no longer taken for a workspace.

### Upgrade
- `template/AGENTS.md: mandatory` — Platform's "Keep the live home out of harm's way" paragraph
  shows a file as its absolute path to Cmd-click, never an `! open` command.

## [1.0.8] - 2026-11-21

The heartbeat follows the home instead of the clock, and the PROPOSED list waits until you open it.

### Changed
- The heartbeat no longer sleeps 23:00–07:00. A wake goes ahead only when another session in the
  home wrote to its transcript within the interval (syncs and agent-run sessions count); a session
  that keeps no transcript keeps waking. `/heartbeat status` says when another session was last
  active.
- `/heartbeat`, with or without an interval, looks for proposals at once at any hour, then waits a
  full interval. Its reply says whether it looked, or why not.
- The cmux Manager's PROPOSED section starts folded and no card opens on its own. A closed card shows
  why it's there under its badges; opening it shows the details and buttons. The Start heartbeat card
  describes the new wake (cmux-custom-manager 0.4.5). The sidebar picks this up on its next sync or
  dashboard refresh.

### Upgrade
- `deps: required` — `cmux-custom-manager` moves to `f885f86` (0.4.5); run `bun install` in the
  plugin root.

## [1.0.7] - 2026-11-20

The setup guide installs the release it names, never what happens to be on `main`.

### Fixed
- `install.sh` and `install.ps1` download their steps from the release tag (`RELEASE`, `$release`)
  instead of the `main` branch, so a push to `main` no longer changes what a new user runs before
  it's released. A test fails when either line lags the plugin's version.

### Changed
- The release skill bumps the setup guides' release line along with the manifests, and its docs
  pass notes that the site's plugin facts wait for the release tag.

### Upgrade
- None — code-only, no bun install or HOME changes.

## [1.0.6] - 2026-11-20

Proposals: the agent lines up sessions worth starting, and one heartbeat session per home keeps
them coming.

### Added
- Proposals: sessions the agent has prepared and waits on a yes for. Start opens a fresh session that
  runs the proposal's prompt, Later brings it back at 08:00, Skip drops it. A source already waiting,
  started in the last day or skipped in the last week is never proposed twice, and the backlog stops
  at 20. The list lives in `.state/proposals.json`.
- `proposal_add`, the tool that adds proposals, and a `proposals` CLI group: `proposals list`,
  `proposals decide <start|later|skip> <id>` and `proposals heartbeat`.
- The heartbeat: `/heartbeat [15m | 2h | off | now | status]` makes one long-running session the
  home's heartbeat. It looks for proposals at once, then every 55 minutes (or the interval you set),
  only while the session is idle, outside 23:00–07:00 in the home's timezone, and while fewer than
  five are showing and the 20-proposal backlog has room. `/proposal <start|later|skip> <id>` decides one without a model turn.
  Both are Claude Code mods; the heartbeat follows its session across `/clear` and `/resume`, and a
  takeover by another session says so on both sides.
- The `proposals` skill is the heartbeat's wake: it looks at tasks, sync, GitHub and every proposal
  source skill, then tops proposals back up to five. It proposes only, and never starts, sends or
  edits anything. A proposal source is a skill named `proposals-<topic>` whose description starts
  "Proposal source:"; the contract is in the skill's `references/sources.md`.
- The cmux Manager shows a PROPOSED section above Needs you, across every home on the Mac. Its
  buttons type the decision into that home's heartbeat tab, a started proposal opens as a tab beside
  the heartbeat, and a home without a heartbeat gets a card that starts one.
- A Discuss icon on every task and goal in the cmux sidebar opens a session on the new `discuss`
  skill: where the task stands, what's unknown, the ways forward, then a choice of next move, with
  nothing built first.
- A tasks-at-a-glance summary in TASKS.md, one line written by sync (and by the heartbeat once it's
  six hours old). The sidebar shows it above Tasks, and the dashboard's Attention tab opens on it in
  the goals banner.

### Changed
- The sidebar opens a session one way everywhere: a tab where you are, or a new workspace in the
  home when no workspace is selected or the selected one can't take a tab.
- The Manager's session titles take two lines, section headers line up with their cards, badges drop
  their dots, and a section's fold follows the data as it arrives (cmux-custom-manager 0.4.4).
- The release skill offers a docs pass after the release: it finds the docs site beside the plugin,
  plans every page the release touches (shown in the question, with every changelog line covered),
  and regenerates the plugin facts and the demo dashboard. It no longer offers to push either repo;
  pushing is the maintainer's once they've checked.
- The README's skill, playbook and tool counts are checked by a test.

### Fixed
- Task titles in the cmux Agents tab take two lines, like reports.
- A task's project pill truncates, so an open Tasks card no longer widens the sidebar.
- The sidebar's tasks summary is one short themed sentence, and its banner stops at three lines.

### Upgrade
- `deps: required` — `cmux-custom-manager` moves to `2a8eb8e` (0.4.4); run `bun install` in the
  plugin root.
- `settings: mandatory` — add `mcp__plugin_agentlayer_agent__proposal_add` to `permissions.allow`
  in `settings.json`.
- `manual: optional` — Proposals need a heartbeat. In Claude Code, run `/heartbeat` in one session
  you'll leave open in the home (in cmux, the PROPOSED card starts one for you). Without one, nothing
  is proposed on its own and nothing else changes.
- `manual: optional` — In the cmux sidebar, each agent on the Mac shows "needs its agent updated"
  until its next sync or dashboard refresh rewrites its part of the sidebar.

## [1.0.5] - 2026-11-19

Files open in your own apps: dashboard links go to the file itself, and the installer sets up the editors.

### Added
- The installer checks for Node.js before Bun, on Mac, Linux and Windows. Any Node on PATH passes,
  and so does fnm's default Node; otherwise the step links to fnm and shows `fnm install --lts`.
- The Mac guide recommends MarkEdit for the agent's notes, right after CotEditor.
- A Default apps step in the Mac guide checks that CotEditor opens `.txt` and `.json` and MarkEdit
  opens `.md`, asks only about the editors that are installed, and lists the Get Info steps for each
  missing kind.

### Changed
- Dashboard file links open the file itself in a new tab by default, on the dashboard, the
  attention pages and the radar's session rows. `MARKDOWN_URL` no longer defaults to Obsidian;
  set it (`obsidian://…`, `markedit://…`) to route links through an app. A value without a scheme
  and `{path}` falls back to plain file links.
- The manual tells the agent to show you a file with `! open <absolute path>`, so your system's
  default app opens it, never an app's link scheme or `open -a` unless you named the app. The init
  and dashboard skills stop naming Obsidian as the way to read the home.
- The radar report is sanitized before its task and plan links go in, so the report's own app or
  file links are stripped while the dashboard's links stay.

### Fixed
- The demo dashboard's week starts on its own Monday, not a day early when the machine's clock is
  already on the next day.

### Upgrade
- `template/AGENTS.md: mandatory` — Platform's "Keep the live home out of harm's way" paragraph
  gains the rule to show a file with `! open <absolute path>`.
- `manual: optional` — Dashboard links now open the file itself instead of Obsidian. To keep
  opening notes in Obsidian, add `"MARKDOWN_URL": "obsidian://open?path={path}&paneType=tab"` to the
  `env` block of `.claude/settings.local.json`, then refresh the dashboard.

## [1.0.4] - 2026-11-19

The cmux sidebar in the order you choose, refreshed on request, and reports by their last edit.

### Added
- `cmux sidebar order <agent>…` puts the named agents first on the cmux sidebar, in that order
  (by agent name in any case, or by home folder when two share a name); the rest keep their order.
  The order holds through every home's refresh, and a new home joins last.
- "Refresh my sidebar" refreshes the cmux sidebar alone in one dashboard call, with no session scan
  first. The dashboard tool runs outside the shell's sandbox, so it can write the sidebar where the
  CLI run from a sandboxed shell can't.

### Changed
- The dashboard tool returns `sidebar` (`written`, `unchanged`, `not-installed`, `not-joined` or
  `failed`), so the agent can say how the sidebar refresh went.
- The dashboard's Reports page and the sidebar's reports list sort by when a report was last
  updated, so a report edited after the day it was filed moves up. The radar, the Today feed and
  session start still go by the filed day.
- The sidebar keeps its agents in the order they joined instead of sorting them by folder.
- The README leads with what the plugin is, the cmux workstation and the one-line installer.

### Fixed
- Three short-named agent chips fit beside the cmux sidebar's tab pill instead of the third
  wrapping to a second line.

### Upgrade
- None — code-only, no bun install or HOME changes.

## [1.0.3] - 2026-11-18

The guided installer, an agent's own colors, skill extensions, and homes that keep their pages as files.

### Added
- A guided installer for macOS, Linux and Windows: `curl -fsSL https://agentlayer.one/install.sh | bash`
  (`irm https://agentlayer.one/install.ps1 | iex` on Windows). It only looks: it runs read-only checks,
  shows each step with the vendor's page or the exact command, waits while you run it, and ticks it on
  the re-check, so on a machine that's set up a run is a column of ticks. It opens with Oppi's banner
  and a menu (set up an agent, prepare this machine, check it); `--prereqs` (`-Prereqs` on Windows)
  prepares a machine without setting up an agent. Two paths are asked first: use the agent from the
  marketplace, or develop the plugin from a local clone.
- Every agent has its own colors: a primary and an accent on a `Colors` line in IDENTITY.md, chosen
  at init from four pairs (or changed with rename-agent) and drawn in the session banner, the
  dashboard's wordmark and the cmux sidebar's agent chip. A home without the line keeps Oppi's
  orchid and mint. The `colors` CLI verb shows the pairs; `--line` prints the exact line.
- A home extends a plugin skill from `extensions/skills/<skill>.md`: session start lists each one,
  the skill reads it before it runs, and the extension wins where the two disagree. A home with
  none adds nothing to the context. Seed export and import carry the folder.
- A home's own report categories: `report_write` takes any kebab-case folder except `captures`,
  and the dashboard lists the plugin's categories first, then the home's. An `.html` report is
  written as it is, with no frontmatter.
- The morning brief flags a red CI run on the code repo's default branch (with the GitHub pack and
  a code repo set up; a passing run adds nothing).
- A browser flow's target can carry its own Chromium flags, added after the shared ones.
- The read-only `cmux settings` verb compares a Mac's Ghostty and cmux configs with the recommended
  ones and prints what's missing, without writing either file; the installer and configure-skills'
  cmux step use it.

### Changed
- Homes keep their pages as files: init writes `"enableArtifact": false` to the home's
  `settings.json`, so Claude Code's Artifact tool no longer publishes the home's pages and plans
  to claude.ai. The manual's routing table says where a page asked for outside a skill goes.
  Set the value to `true` to have Artifacts back (project settings can only turn them off).
- Codex homes default to `gpt-6.2-sol` at high effort. A user-global Codex config still on a past
  home default is shown the line that replaces it, marked `# replaces`.
- Helpdesk's org rules come from the home's `extensions/skills/helpdesk.md` instead of a
  `references/org.md` beside the skill.
- Per-agent billing and `agent`: the installer's closing start line says `agent` for a home with
  its own Claude subscription and `claude` for the others; the cmux settings check recommends
  `agent` for the Claude Code button when a home has one; init's billing step says to switch the
  button too.
- The session banner's Agent line leads with the agent's emoji.
- A home moved in place (same folder, new plugin) reads as moved from that plugin, not copied,
  and the move check skips its stale-path scan.
- The seed wizard on agentlayer.one is retired; a seed bundle comes from a teammate's export. A
  bundle the wizard made still imports.
- The work model and the cmux sidebar entry carry the agent's colors, so both schemas move up one;
  each home rewrites its own on its next refresh.

### Fixed
- Pack pickers in init and configure-skills listed up to eleven packs in one question, so packs got
  merged into shared options; each picker now asks three questions with every pack its own option.
- The Windows installer names a tool by its full path when the window you started it in can't find
  it yet, for every command it shows, not only the last one.

### Upgrade
- `script: required` — run skills/upgrade/scripts/1.0.3.ts (a Codex home whose `.codex/config.toml` sets `model = "gpt-6.1-sol"` moves to `gpt-6.2-sol`; any other model, and a home with no Codex config, is left as it is).
- `template/AGENTS.md: mandatory` — a routing row for a page or document asked for outside a skill, and `extensions/skills/` in the home's tree.
- `settings: mandatory` — upgrade's baseline reconcile adds `"enableArtifact": false` to `settings.json` when neither home settings file sets `enableArtifact`. Applied automatically; set it to `true` to keep Artifacts.
- `manual: optional` — a home whose agent isn't Oppi shows Oppi's colors until IDENTITY.md has a `Colors` line under `## Who`. To pick a pair, ask the agent to "show me the color pairs and set mine": it shows the four with the plugin's `colors` verb and writes the line `colors --line=<choice>` prints below the `Emoji` line.
- `manual: optional` — with the cmux pack, every other home in the sidebar shows "needs its agent updated to show here" until that home runs `/agentlayer:upgrade` (or a dashboard refresh) on this version.
- `manual: optional` — an organisation plugin that ships helpdesk org rules at `skills/helpdesk/references/org.md` no longer has them read: move that file's text into each home's `extensions/skills/helpdesk.md`.

## [1.0.2] - 2026-11-17

The cmux pack: an AgentLayer sidebar in cmux, fed by one model of the home's projects and tasks
that the dashboard and TASKS.md now read too.

### Added
- The cmux pack (macOS, cmux 0.65.2 or later): an AgentLayer panel in cmux's right sidebar that
  every agent home on the Mac can join. **Manager** lists every agent session, sorted by what
  needs you. **Agents** has a chip per home and three tabs: Projects (task search, a Tasks card
  with what's overdue and due this week, projects grouped at work, blocked and quiet), Reports
  (pins, then the newest reports by day) and Goals (today through the year). The dashboard and
  roadmap open as full tabs. Set it up with configure-skills; there are no keys or permissions.
- `cmux sidebar install | refresh | remove` CLI verbs, and every dashboard refresh keeps the
  sidebar current.
- init offers the Helpdesk, App Store and cmux packs with the others; cmux is ticked by default
  when init runs inside cmux.
- A report's status shows as a word with a coloured badge, on the dashboard and in the sidebar.

### Changed
- One work model of the home's projects and tasks, read once per rebuild and kept in
  `.state/work.json`; the dashboard, TASKS.md, `task_scan` and the sidebar all derive from it,
  with one priority order, one set of due-date words and one reading of a date.
- The dashboard's Goals read like the sidebar's.
- Outside Obsidian, the dashboard opens HTML pages as pages in a new tab.
- The agent rows under the prompt are drawn by a mod, since Claude Code 2.1.323 removed
  `subagentStatusLine`; they show the agent type, its description and a context bar.
- The plugin declares Claude Code 2.1.314 or later, so an older host skips it rather than
  half-loading it, and names the AgentLayer logo as its icon.

### Fixed
- Dashboard writes run one at a time, each from the files as they are, so two refreshes can't
  overwrite each other.
- The sidebar reads its file back whatever its titles hold, and keys a project's links by where
  they go rather than their title.

### Removed
- The plugin's `subagentStatusLine` setting and the `statusline --subagent` renderer, which
  printed a deprecation warning at every session start.

### Upgrade
- `deps: required` — new dependency `cmux-custom-manager` (the sidebar's library); run `bun install` in the plugin root.

## [1.0.1] - 2026-11-16

A hardening release: fixes from a full review of the plugin and a second model's adversarial
review, a reorganised source tree, and a moved home that checks its move before finishing it.

### Added
- A moved home's first session checks the move with you before the upgrade and the sync
  rewrite its lines: it reads the change list the move saved, flags renames that meant someone
  else, and puts back the ones you pick. It then lists what is left of the move note's
  checklist.
- `upgrade` flags a home missing from the auto-mode "Agent homes:" entry, and a Codex-wired home
  whose Codex has no `agentlayer` plugin.
- A new home that keeps the name Oppi gets its nickname, Ops.

### Changed
- `curl_run` accepts a listed set of request flags and one URL per call, and reads no `.curlrc`,
  instead of refusing known-bad flags.
- Every outbound request has a deadline and stops when its call is cancelled.
- Codex wiring is named after the plugin: `[mcp_servers.agentlayer]`, `[permissions.agentlayer]`
  and `.codex/rules/agentlayer.rules`, so it no longer shares the bare `agent` name with your own
  Codex config.
- Source layout: each domain owns its `tool.ts` and one registry imports them; only entry points,
  config and the registry sit at the `src/` root; `shared/` holds cross-domain code only; hook
  verbs live in `src/hooks`. The paths a home stores (`src/cli.ts`, `src/server.ts`) are
  unchanged. The repo has a contributor manual (`AGENTS.md`).
- The README leads with AgentLayer and introduces Oppi; the changelog notes that `agent-kevin`
  ends at 0.9.5.

### Fixed
- Security: tool paths that could write outside the home or hand out its secrets; curl's
  `--next` and `--variable` bypasses; the secret store's keys reaching child processes; Slack
  messages now wrapped as untrusted, like every other outside source.
- Capture: the session briefing is redacted (the whole first turn, before it is cut); three ways
  a capture lost turns; an inbox item's frontmatter reads back whatever the file is called.
- Session start: the size cap never cuts a warning, and the session tail is where the session
  ended, keeps its role label and stays within its cap.
- Tasks: five ways a task file lost data or a task went missing.
- Knowledge: feedback logged mid-compile stays pending, and prune repoints the days it deletes.
- The CLI reads the named home's settings, survives a mistyped time zone, and keeps a note that
  starts with `--`.
- A report's title, summary or extra key can't break the report or its index line.
- Atomic rewrites keep the file's mode; `.env` files read `export` lines; one cadence writer,
  which never replaces a damaged file.
- The GitHub sweep compares "new since the last sweep" as instants, not strings.
- Four skill scripts that wrote or matched the wrong thing.
- A moved home's first session always syncs, even across a restart.

### Upgrade
- `manual: required` — only for a home wired for Codex on 1.0.0. The upgrade's `codex_setup` writes the new `agentlayer` tables but leaves the old ones: in the home's `.codex/config.toml`, delete `[mcp_servers.agent]` and `[permissions.agent]` and set `default_permissions = "agentlayer"`, then delete `.codex/rules/agent.rules`. A home without `.codex/` has nothing to do.

## [1.0.0] - 2026-11-15

The first release as `agentlayer`, with Oppi 🐙 as the agent a new home wakes up with. A home
moves here from `agent-kevin` with that plugin's `/agent-kevin:move`, which copies it to a new
folder; this release's upgrade then finishes the move.

### Added
- Oppi, the default agent: name, octopus avatar, and "Many arms, one brain" in SOUL.
- find-session searches the brain's session logs as well as Claude Code's transcripts, and
  loads a session it can't resume from this folder.
- A moved home's first session says where it came from, finishes the move, remembers it in
  Key Context, and offers the sessions noted for it.

### Changed
- The plugin is `agentlayer` and its MCP server is `agent`: commands are `/agentlayer:<skill>`
  and tools `mcp__plugin_agentlayer_agent__<tool>`.
- The package lives at the plugin root, and the CLI is `src/cli.ts`, run with `bun`; there is
  no `bin/` folder.
- The plugin root, its name, its version and the CLI path each come from one place.

### Removed
- Upgrade scripts and legacy names from the 0.x releases; a home arrives here through the move.

### Upgrade
- `deps: required` — the package moved to the plugin root; a checkout runs `bun install` there once.
- `template/AGENTS.md: mandatory` — the bundled server is `agent`, captures go through the `capture` tool, and the CLI line names `src/cli.ts`.
- `template/SOUL.md: optional` — a new core truth, "Many arms, one brain".
- `template/knowledge/concepts/audit-premise-decay.md: optional` — `/agentlayer:` names (already applied by the move).
- `template/knowledge/concepts/karpathy-wiki.md: optional` — `/agentlayer:` names (already applied by the move).
- `template/knowledge/concepts/markdown-native-task-management.md: optional` — `/agentlayer:` names (already applied by the move).
- `template/knowledge/concepts/self-evolution-loop.md: optional` — `/agentlayer:` names (already applied by the move).
- `template/rules/swift.md: optional` — `/agentlayer:` names (already applied by the move).
- `manual: optional` — for an agent that took the name Oppi: IDENTITY's Vibe can end "An octopus at heart: many arms working at once, one brain behind them." (the upgrade never edits IDENTITY's `## Who`).
