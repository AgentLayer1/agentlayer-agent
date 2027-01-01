<div align="center">

<img src="assets/oppi-avatar.png" alt="Oppi, the AgentLayer octopus" width="180" />

# Change models. Keep the brain.

**AgentLayer turns Claude Code, Codex or Antigravity into an agent that remembers your work, in a folder you own.**

<p>
  <a href="https://agentlayer.one/docs"><img src="https://img.shields.io/badge/Docs-agentlayer.one-7740EF.svg" alt="Documentation"/></a>&nbsp;
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License"/></a>&nbsp;
  <a href="https://docs.claude.com/en/docs/claude-code"><img src="https://img.shields.io/badge/Claude_Code-plugin-orange.svg" alt="Claude Code plugin"/></a>&nbsp;
  <a href="https://developers.openai.com/codex"><img src="https://img.shields.io/badge/Codex-plugin-black.svg" alt="Codex plugin"/></a>&nbsp;
  <a href="https://agentlayer.one/docs/about/platforms"><img src="https://img.shields.io/badge/macOS_·_Linux_·_Windows-supported-success.svg" alt="macOS, Linux and Windows"/></a>
</p>

**[Meet Oppi →](https://agentlayer.one/oppi)** · **[Read the docs →](https://agentlayer.one/docs)**

</div>

---

It knows your projects, your people and your rules, and keeps all of it as plain files on your computer, so switching models never means starting over. Runs on [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex](https://developers.openai.com/codex) or [Antigravity](https://antigravity.google/docs/getting-started), with more frontier and open-weight models coming.

Already have months of chats somewhere else? [Bring your history](https://agentlayer.one/docs/getting-started/bring-your-history) from ChatGPT, Claude or your coding agents, or [move from Cursor](https://agentlayer.one/docs/getting-started/move-from-cursor) (now Grok Build).

## Meet Oppi

Your agent wakes up as Oppi 🐙. An octopus keeps many arms busy at once with one brain behind them, and that is how it works for you: several jobs in flight, one memory of all of them. Call it whatever you like; Oppi is just who shows up first. See [why an octopus](https://agentlayer.one/docs/run/naming#why-an-octopus).

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/mac-app.webp" />
  <img src="assets/mac-app-light.webp" alt="Oppi for Mac with three agents, Oppi, Nova and Scout: an agent's jobs, its tasks and inbox, and its reports" width="900" />
</picture>
</div>

On a Mac, the optional [Oppi menu bar app](https://agentlayer.one/docs/workstation/mac-app) keeps your agents one click away: each agent's inbox, jobs, tasks, projects, goals and reports in one panel, with its heartbeat running in the background. Press Start on something and the session opens in the terminal you picked: we recommend [Rex](https://superlogical.com/rex), and [cmux](https://cmux.com) works too. [Download the app](https://agentlayer.one/oppi#mac-app). It's a companion, so everything works without it: the same page opens from disk in any browser.

## Install

One line starts a setup guide. It checks your machine and shows each step with its link or exact command; you run every command, and it ticks the step when it's done. It never uses sudo.

**macOS or Linux:**

```bash
curl -fsSL https://agentlayer.one/install.sh | bash
```

**Windows** (PowerShell 7):

```powershell
irm https://agentlayer.one/install.ps1 | iex
```

It walks through git, Bun, Claude Code or Codex, your agent's folder (`~/Documents/Agents/Oppi` by default) and the plugin, then hands you the line that starts setup. You can [read the guide first](install/). Flags and details: [Quickstart](https://agentlayer.one/docs/getting-started/quickstart).

**Starting with Codex?** On a Mac or Linux the guide asks which you use, and needs only one of them. On Windows it still needs Claude Code.

**Rather do it yourself?** [Install by hand](https://agentlayer.one/docs/getting-started/install) has every step, one at a time.

**Leaving?** Run the same line and choose the last option, *See what AgentLayer changed, and remove it*. It lists everything AgentLayer put on your machine, then walks through removing it, one command at a time, for you to run. → [What AgentLayer changes on your machine](https://agentlayer.one/docs/run/uninstall)

## Who it's for

Anyone who would use an agent that remembers, not only engineers. Pick the path that fits you:

| You | Start with |
|---|---|
| **Lead a team** | [Daily rhythm](https://agentlayer.one/docs/use/daily-rhythm) for briefings and goals, then [Seed bundles](https://agentlayer.one/docs/run/seed-bundles) to hand the agent to your team |
| **Write code** | [The engineer skill](https://agentlayer.one/docs/engineering/engineer), then [Pull requests](https://agentlayer.one/docs/engineering/pull-requests), [Worktrees](https://agentlayer.one/docs/engineering/worktrees) and [the Mac app](https://agentlayer.one/docs/workstation/mac-app) to see what needs you |
| **Run support** | [Helpdesk](https://agentlayer.one/docs/packs/helpdesk) for the ticket queue, then [Slack](https://agentlayer.one/docs/packs/slack) and [Attention](https://agentlayer.one/docs/use/attention) to see who is waiting on you |
| **Want a personal assistant** | [Your first ten minutes](https://agentlayer.one/docs/getting-started/first-ten-minutes), then [Daily rhythm](https://agentlayer.one/docs/use/daily-rhythm) and [Capture](https://agentlayer.one/docs/use/capture) |

## Architecture

```mermaid
flowchart TB
    subgraph models["Models"]
        direction LR
        claude["Claude"] ~~~ gpt["GPT"] ~~~ gemini["Gemini"]
    end
    subgraph hosts["Hosts · their own plugin systems, not a fork"]
        direction LR
        cc["Claude Code"] ~~~ codex["Codex"] ~~~ ag["Antigravity"]
    end
    subgraph ours["agentlayer · Apache-2.0"]
        direction LR
        hooks["Hooks"] ~~~ mcp["MCP server"] ~~~ skills["35+ skills"] ~~~ packs["Packs"]
    end
    subgraph files["Your files"]
        direction LR
        brain["Markdown brain in git"] ~~~ manual["AGENTS.md in every repo"]
    end
    models --> hosts --> ours --> files
    classDef lime fill:#c6f432,stroke:#0a0a0b,color:#0a0a0b
    class hooks,mcp,skills,packs lime
    style ours stroke:#c6f432,stroke-width:2px
```

The host runs the model. agentlayer loads through the host's own plugin system and adds what it forgets between sessions: a brain it reads before your first prompt, rules it can't skip, and tools for the work around the code. Everything it keeps is a file you can `cat`, `grep` and `git log`.

## The loop

```mermaid
flowchart LR
    S["<b>Sessions</b><br/>Every conversation,<br/>saved when it ends"]
    K["<b>Knowledge</b><br/>Compiled into notes it<br/>reads before you type"]
    P["<b>Projects</b><br/>Tasks and plans<br/>it keeps current"]
    R["<b>Results</b><br/>Briefs, reviews<br/>and shipped work"]
    S -->|capture| K
    K -->|informs| P
    P -->|generate| R
    R -->|feeds the next session| S
```

Every session is saved when you exit. Saved sessions are compiled into notes the agent keeps. Those notes load before you type a word in the next session. Everything else is built around that loop: skills and tools feed it and act on what it knows. → [How the brain works](https://agentlayer.one/docs/reference/the-brain)

## How it behaves

- **You drive.** It never starts a session on its own. Ask in plain words and it picks the skill; you never have to remember a command.
- **No metered API key.** Its tools return prompts and [your own session does the thinking](https://agentlayer.one/docs/run/hosts#billing), on the plan you already have.
- **Local by default.** No cloud sync unless you put the folder somewhere that syncs. Keys sit in a store the agent's own tools cannot read. See [Privacy](https://agentlayer.one/docs/run/privacy).
- **One plugin, many agents.** A personal agent and a work agent share one install and keep [separate folders](https://agentlayer.one/docs/run/another-agent). Always launch from the agent's folder: that's what loads the plugin and keeps agents apart.

## What's in it

- **35+ [skills](https://agentlayer.one/docs/reference/skills)** with 100+ playbooks: briefings, goals, attention and standup, engineering and PR review, sync, finances and tax, helpdesk, trips, SEO, and more.
- **80+ [MCP tools](https://agentlayer.one/docs/reference/mcp-tools)** for tasks, knowledge, reports, history, worktrees, GitHub, databases, a bundled browser and search.
- **Four [hooks](https://agentlayer.one/docs/reference/hooks)** that load the brain at session start and capture the session at the end.
- **Opt-in [packs](https://agentlayer.one/docs/packs):** Browser, Search, Media, Video, SEO, Notes, GitHub, Database, API, Xcode, Codex, Antigravity, Helpdesk, App Store, Slack, Finances, Oppi for Mac, Remote MCP servers, Claude account, Codex account and Secret store.
- **A [dashboard](https://agentlayer.one/docs/dashboard)**, one static HTML page of your agent's day, work and brain, regenerated on every sync.

## Documentation

Everything lives at **[agentlayer.one/docs](https://agentlayer.one/docs)**, also served as [llms-full.txt](https://agentlayer.one/llms-full.txt) for models.

| Section | Start with |
|---|---|
| [Start here](https://agentlayer.one/docs/getting-started/quickstart) | Quickstart · Your first ten minutes · How it works · What setup asks · Install by hand |
| [Use it](https://agentlayer.one/docs/use/daily-rhythm) | Daily rhythm · Attention · Tasks · Capture · Sync |
| [Workstation](https://agentlayer.one/docs/workstation) | The rig · Terminal · Oppi for Mac · Editor and tools |
| [Engineering](https://agentlayer.one/docs/engineering) | The engineer skill · Pull requests · Second-model review · Worktrees · Releases |
| [Connect it](https://agentlayer.one/docs/packs) | GitHub · Database · Browser · SEO · Slack · Helpdesk · App Store · Xcode · API |
| [Run it](https://agentlayer.one/docs/run/updating) | Updating · Hosts · Configuration · Adding another agent · History · Privacy |
| [Reference](https://agentlayer.one/docs/reference/the-brain) | How the brain works · Agent home · Skills · MCP tools · CLI · Hooks · [Changelog](https://agentlayer.one/docs/changelog) |
| [About](https://agentlayer.one/docs/about/faq) | FAQ · Platforms and limits · Contributing |

## Updating

Pull the new plugin version on your host (`/plugin update agentlayer@agentlayer` in Claude Code; nothing in Codex, which updates it by itself, or in Antigravity, which loads it in place), then run the `upgrade` skill. The plugin update refreshes code; `upgrade` brings your folder in line, backing up first, and refreshes Codex's own copy of the plugin when the home uses Codex. On a version from before 1.0, your home moves to a new folder instead. → [Updating](https://agentlayer.one/docs/run/updating)

## Contributing

Pull requests welcome: new opt-in packs, read-mostly MCP tools, platform hardening, docs. Open an issue first for architectural changes; the plugin's contract with the markdown home is intentional. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Licensed under the [Apache License, Version 2.0](./LICENSE). `agentlayer` is © AgentLayer · [agentlayer.one](https://agentlayer.one). See [NOTICE](./NOTICE) for the attribution stanza.

---

<div align="center">

<a href="https://agentlayer.one"><img src="assets/agentlayer-logo.png" alt="AgentLayer" height="40" /></a>

**Built by [AgentLayer](https://agentlayer.one)** · *Change models. Keep the brain.*

</div>
