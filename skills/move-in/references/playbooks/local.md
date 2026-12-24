# Local — coding agents' history on this computer

For the folders where Claude Code, Codex, Antigravity or Cursor ran. Cursor became Grok Build on 30 November 2026; `cursor` in the results covers both names. `history_scan` lists them without reading them; `history_import` brings the picked ones in, in tiers by age and size. Setup's Step 5e runs steps 1–3 and saves the picks; the first session after setup offers **Absorb your history**, which starts at step 4 with those picks.

## 1. Scan

Call `history_scan`. No folders and no memory files: say no local agent history was found, and stop. When `pending` holds picks and the operator came from the welcome or asked to absorb them, go to step 4 with them.

## 2. Show and pick

One numbered list, newest first, at most 20 folders (say `more` shows the rest), each row:

`<n>. <folder, with ~ for the home folder> · <hosts> · <sessions> sessions · <first> to <last> · ~<estimatedTokens in k> tokens`

Add `(gone)` to a folder that no longer exists and `(imported <at>)` to one in `imported`, whose next import takes only newer sessions. Then the global memory files, continuing the numbers:

`<n>. <host>'s memory of you · <path>`

Under the list, one line on what was left out, counted by reason from `skipped`: *"Left out: 2 agent homes, 1 former agent home, 14 temporary folders."* `no folder` counts the Cursor chats that name no folder still on this computer: say how many, and that they stay in Cursor. When `unread` isn't empty, a store is there but couldn't be opened: name it with its reason, and suggest quitting Cursor and scanning again. Then ask:

> Which should I bring in? Reply with numbers (`1, 3, 5`), `all`, or `skip`. Nothing is picked unless you say so. The memory files are worth it: they're what your old agent already learned about you.

Folders full of a client's or employer's work belong in the agent that does that work: say so in one line when a folder's name suggests it, and let the operator decide.

**From Cursor.** When any row's hosts include `cursor`, say two things in one short note. The rules they typed into its settings live in their account, not on this computer: copy them from **Customize → Rules** and paste them here, and capture what they paste with `capture --kind=feedback`. And cloud agents ran on the maker's servers, so those chats aren't in the list.

**The size warning.** Add up the picks' `estimatedTokens`. Over `largeTokens`, say before going on:

> This is a big move, about <total>k tokens. The first time, absorbing it uses a large share of your plan's usage. After that, only new sessions are read, so it costs far less. Pick fewer folders to make it lighter.

and ask again: keep the picks, or change them.

## 3. Projects

For the picked folders with `git: true` and `exists: true`, ask once:

> Which of these should be projects too? I'd make a project for each, and watch its recent git activity at the start of every session. Numbers, `all`, or `none`.

For each yes: create the project with the `project` skill's create playbook (`<plugin root>/skills/project/references/playbooks/create.md`), naming it after the folder (the operator's go is given, so skip its confirmation), and add the folder to `env.AGENT_GIT_REPOS` in `.claude/settings.local.json` (comma-separated, `~` allowed), keeping the paths already there.

**Under setup, stop here.** Save the picks with `history_import` (`mode: save`, the picked `folders` and `memory`) and go back to setup.

## 4. Estimate

`history_import` with `mode: estimate` and the picks. Show one table: folder · sessions in full · summarized · as messages · dropped · ~tokens, and the total. When `large` is true, give the warning from step 2 with this exact total. Then ask (`AskUserQuestion` under Claude Code): **Go**, **Pick fewer** (back to step 2), or **Later** (`mode: save` with these picks, so the next session's welcome offers them again; stop).

## 5. Import

`history_import` with `mode: run`. It writes each folder's notes to `knowledge/raw/inbox/history/<folder>/` and returns `summarize`. When `unread` isn't empty, say which store was missed; the next import looks for its chats again.

## 6. Summaries

Each `summarize` entry is one folder's middle tier: sessions too many or too long to keep in full. For each, write a summary from `input` to `output`, with a subagent per entry where your host has them (they run side by side), otherwise yourself, one at a time. The brief for each:

> Read `<input>` in full, in parts if it's long. It holds one folder's coding-agent sessions, newest first: **You** is the operator in their own words, **Agent** the coding agent. Write `<output>` as Markdown that a reader with no access to the transcripts can use, with this frontmatter: `title: "History: <folder name>, summary"`, `type: history`, `folder: "<folder>"`, `depth: summary`, `covers: <first day> to <last day>`. Sections: **What this folder is**; **Workstreams** (each: what it was, where it stood at last mention, the date); **Decisions** (date, decision, why); **How the operator works** (preferences, rules and corrections, quoting their words, with dates); **People, tools and services**; **Open loops**. Cite the session date after each fact. Only what the sessions say. Leave out secrets, keys and credentials. Write the file and nothing else.

When an output is written, delete its input: it sits outside the inbox only so the compile never takes it raw.

## 7. File it

Run the `knowledge-compile` skill. Then close as the skill's rules say: a table of what the brain learned and where it lives, the sessions each folder dropped, and one line that later imports read only newer sessions.
