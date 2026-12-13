# 📦 Pack my history for my agent

I'm moving to an AI agent that runs on my computer and keeps its memory as files. Pack everything you know about me and my work into a folder of clean notes, so my agent starts out knowing what you know. The agent will read these files cold, with no access to this account, so every file has to make sense on its own.

```
Your memory + our past chats  ──►  one zip of Markdown notes  ──►  my agent
```

## First, check what you can reach

Before anything else, work out which of these you can actually use here, and list them at the top of `00-readme.md`:

- your saved memories about me, or a memory summary
- my custom instructions, or what I've told you about how to respond
- a search of our past chats
- the files in this Project, if we're inside one

If you can search past chats, follow **How to search** below. If you can't, write everything from your memory and what you already know about me, and say in `00-readme.md` which topics I should check myself.

## How to search

Work through your memory and our past chats in four passes. Run as many searches as each pass needs.

1. **Memory.** List everything you remember about me, word for word.
2. **Topics.** Search each of these, then follow whatever comes up:
   my company and what it sells · products and services · plans and pricing · customers and clients · partners and suppliers · vendors and contractors · team and hiring · goals and strategy · launches and deadlines · marketing, sales, and growth · finances, fundraising, and investors · legal, compliance, and regulation · technology and the product roadmap · competitors · my role and how I work · what I come back to often, work or not · plus anything I named in my message.
3. **Time.** Go month by month, from my most recent chat back to my first.
4. **Names.** Search every person, company, product, and project name the first three passes turned up.

Stop when two rounds of searching in a row turn up no chats you haven't already seen.

## Rules

- **Only what's in our chats or your memory.** Don't fill gaps with general knowledge about my company or industry.
- **Cite everything.** After each fact, add `(source: "Chat title", YYYY-MM-DD)`. If you can't name the chat, write `(source: memory)`. Never make up a chat title or a date. Mark anything you inferred as `(inferred)`.
- **Keep numbers and dates exact.** Write dates out in full (`2026-08-14`, not "last Tuesday").
- **Keep both sides of a conflict.** If two chats disagree, list both, newest first, and flag it `⚠️ conflict`.
- **Quote short decisions word for word.**
- **Leave out** passwords, API keys, card or bank numbers, and ID numbers. Leave out personal matters unless they shape how I work.

## What to produce

One zip named `history-<app>-YYYY-MM-DD.zip`, where `<app>` is `chatgpt` or `claude`, containing **Markdown files only**. Every file opens with this frontmatter:

```yaml
---
title: <title>
type: <readme | profile | memory | company | strategy | decisions | workstreams | people | open-loops | timeline | index | artifact>
covers: <first chat date> to <last chat date>
generated: <today's date>
---
```

| File | What goes in it |
|---|---|
| `00-readme.md` | What you could reach, what's inside: the number of chats found, the date range, how many searches you ran, the gaps you know about, and the file list |
| `01-about-me.md` | My role and responsibilities, background, how I work and decide, how I like to communicate, what I care about, and what keeps frustrating me |
| `02-memory.md` | Every memory entry, word for word, and my custom instructions, word for word |
| `03-company.md` | My company or main work: what it sells and to whom, plans and pricing, partners, the team and who does what, and every metric mentioned (with its date) |
| `04-goals-and-strategy.md` | Every ambition, target, deadline, priority, and north-star idea, with who said it and when, plus where they pull against each other |
| `05-decisions.md` | A table: date · decision · why · options turned down · source |
| `06-workstreams.md` | One section per initiative: what it is, its status at last mention, the owner, the next step, blockers, and when it last came up |
| `07-people-and-orgs.md` | A table: name · who they are · relationship to me · what's in flight with them · last mention |
| `08-open-loops.md` | Open questions, risks, promises I made, things I said I'd do, and debates nobody settled |
| `09-timeline.md` | What happened, month by month |
| `10-chat-index.md` | Every chat you found: date · title · topic · one-line summary · which files it fed |
| `artifact-<short-name>.md` | One file for each substantial thing we made together (a memo, plan, email, pitch, or analysis), in its final version and **in full**, with its source chat |

If a file has nothing to put in it, still create it and write `Nothing found` with the searches you ran.

**If you run out of room:** deliver what you have as the zip, list what's left in `00-readme.md`, and give me one line to paste into a new chat to finish. That new chat names its files `part2-…` so nothing gets overwritten.

**If you can't make a zip:** give me each file as its own download, using the same names. If you can't make files at all, write each file in its own code block, with its file name on the line above it.

## If we're inside a Project

Cover **only this Project**, since its chats are separate from the rest. Then:

- Name the zip `history-<app>-<project-name>-YYYY-MM-DD.zip`.
- Start every file name with `<project-name>-` (for example `product-launch-05-decisions.md`).
- In the readme, also include the Project's instructions word for word, plus a list of its files with a summary of each.
- Copy any text file the Project holds into the zip in full, named `<project-name>-artifact-<file-name>.md`.

## When you're done

Reply with:

1. How many chats you covered and the date range
2. The five things my agent most needs to know about me and my work
3. What you couldn't find or weren't sure about

Keep it short. The zip has the detail.
