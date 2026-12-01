# The agent (Steps 1–3)

## Step 1 — Banner + intro

Print the welcome banner inside a fenced code block (the fence preserves the ASCII art literally). Its last line is `===<NAME>=== <EMOJI>`: the home's own name in capitals and its emoji from IDENTITY.md on a re-run, `===OPPI=== 🐙` on a fresh home:

````
```
 ╔═╗ ╔═╗ ╔═╗ ╔╗╔ ╔╦╗
 ╠═╣ ║ ╦ ║╣  ║║║  ║ 
 ╩ ╩ ╚═╝ ╚═╝ ╝╚╝  ╩ 
===<NAME>=== <EMOJI>
```
````

Then below the banner, plain prose (no leading whitespace, no numbered lists — the question-mark glyph signals "a step the agent will ask you about"):

> Welcome. Your agent will set up here: `<HOME_DIR>`.
>
> This onboarding takes about 5 minutes and walks through seven steps:
>
> ❓ What to call your agent (default: Oppi)
> ❓ Starting from a teammate's seed bundle? (applied automatically after the scaffold)
> ❓ <AGENT_NAME>'s character, accept or refine
> ❓ <AGENT_NAME>'s role, accept or refine
> ❓ Your basics: name, home timezone
> ❓ Optional: paste any URLs about you (blog, LinkedIn, GitHub, etc.)
> ❓ Optional: paste a path or URL for your avatar (gets linked into knowledge/user/profile.md)
> ❓ Optional: should knowledge/ and projects/ live somewhere outside the home directory?
> ❓ Communication style and values
> ❓ Signal topics to track in your briefings (<AGENT_NAME> proposes a starter set)
> ❓ Keep a history of <AGENT_NAME>'s memory, so changes can be undone (recommended)
> ❓ Optional: set up packs (web and research, code, support, your workspace including finances, extensions)
> ❓ Confirm + scaffold
>
> A few of the steps will prompt Claude Code for permission to run Bash commands, write files, or fetch URLs.

---

## Step 1b — Name the agent

The plugin is called `agentlayer`, and the agent it scaffolds is called Oppi unless the
operator picks another name. The **display name** (what it calls itself, what the dashboard renders,
how you address it) is pure data in `IDENTITY.md`. The **namespace** (`/agentlayer:`
commands, the `.state/` data dir, MCP tool names) comes from the
plugin manifest and stays put either way. Renaming costs nothing and breaks nothing.

**On a re-init, the current name is the default, not `Oppi`.** Step 0's re-run path
overwrites `IDENTITY.md`, `SOUL.md`, `USER.md` and `AGENTS.md`, so offering `Oppi` to
an operator who renamed their agent would quietly rename it back and rewrite every one
of those files around the old name. Read what's there first:

```bash
grep -m1 '^- \*\*Name:\*\*' "$HOME_DIR/IDENTITY.md" 2>/dev/null
```

Whatever that returns is the default below. Only fall back to `Oppi` when the file or
the field is absent (a genuinely fresh home).

**A name passed in is the default on a fresh home.** The setup guide ends with
`/agentlayer:init name=<Name>` when the operator already picked a name there. On a fresh
home, offer that name as the recommended option instead of `Oppi`, so they aren't asked
to type it twice. It goes through the naming rule below like any typed answer, and on a
re-init the name in `IDENTITY.md` still wins.

Ask it plainly with `AskUserQuestion`:

> **What should this agent be called?**
> - **`<current-or-Oppi>`** (recommended) — keep it as is
> - **Something else** — type a name; the agent introduces itself that way from here on

Then, only when the answer is NOT the default:

> **An emoji for it?** (default `🐙`) — shows up in the banner and the dashboard header.
>
> **Its colors?** First print the choices, each drawn in its own colors (the chat
> renders them):
>
> ```bash
> bun "<plugin root>/src/cli.ts" colors
> ```
>
> Then ask with `AskUserQuestion`, one option per pair, labelled with its squares:
> `🟪🟩 Orchid & mint` (recommended, Oppi's), `🟦🟧 Ocean & coral`, `🟥🟨 Crimson & gold`,
> `🟧🟦 Amber & teal`. **Other** takes two hex codes, primary then accent
> (`#RRGGBB #RRGGBB`). The banner, the dashboard and the session banner draw the agent in
> these.
>
> **An avatar?** Paste a local path or URL, or `skip`. The plugin ships Oppi's avatar;
> a differently-named agent has none, so `skip` is a fine answer and leaves the image
> out of `IDENTITY.md` entirely.

Stage three values for Steps 2, 3 and 7:

- `AGENT_NAME` — the answer, or `Oppi`
- `AGENT_EMOJI` — the answer, or `🐙`
- `AGENT_COLORS` — the line `bun "<plugin root>/src/cli.ts" colors --line=<choice>`
  prints: the pair's number (1–4), or the two codes quoted (`--line="#RRGGBB #RRGGBB"`). Exit
  2 means the codes didn't parse: ask again. Default name: `--line=1`, unasked. On a
  re-init, the current `- **Colors:**` line's value, read like the name.
- `AGENT_AVATAR` — the home-relative path the image will land at, which Step 7 then
  copies to. Default name: `assets/oppi-avatar.png`. Renamed with an image:
  `assets/<name-lowercased>-avatar.<ext>`. Renamed without one: empty.

Decide the path here, not in Step 7 — Step 3 writes it into `IDENTITY.md` before Step 7
runs, so leaving it open until then strands an unresolved token in the file.

**Naming rule, enforced not suggested — an allowlist, and only this one.** The name
must match `^[A-Za-z0-9][A-Za-z0-9 -]*$`: letters, digits, spaces and hyphens, starting
with a letter or digit. Anything else is rejected, and you offer the closest clean form
instead of accepting it.

That's stricter than markdown needs, deliberately. The value is pasted into a `sed`
replacement in Step 7, read back out of `IDENTITY.md` by the dashboard's line parser,
and rendered inside markdown link syntax. `&` and `\` are `sed` replacement
metacharacters, `|` is the delimiter that block uses, and `[`, `]`, backticks and
newlines break the parse on the way back out. One allowlist closes all of them without
anyone having to remember which character breaks which stage.

Everything downstream keys off `AGENT_NAME`: it fills `{{AGENT_NAME}}` in every
template, and `/agentlayer:upgrade` reads it back out of `IDENTITY.md` on every future
update so template changes arrive phrased in this agent's name instead of proposing
"Oppi" back. An operator can also change their mind later with
`/agentlayer:rename-agent`.

---

## Step 1c — Starting from a seed bundle?

If the operator mentioned a seed bundle when invoking init (a `*-seed.zip` from a
teammate's `/agentlayer:seed export`), or you want to
offer it, ask:

> **Do you have a seed bundle from a teammate?**
> A seed bundle pre-loads this agent with a teammate's setup — possibly its name and
> character, plus project docs, knowledge, custom skills, and tool registrations.
> - Yes — I'll apply it right after the scaffold
> - No — fresh start

If yes: collect the zip path and verify it exists (`test -f`). Note it for the end of
the flow — **do not** apply it now (the import tool requires the scaffolded home this
init is about to create).

**How a seed changes the remaining steps.** Peek at what the bundle carries
(`unzip -l <bundle> | grep -c "files/IDENTITY.md"` — 1 means identity travels):
- **Identity in the bundle** → Steps 1b–3 (name, SOUL, IDENTITY) become
  placeholders the import will overwrite. Say so, take the defaults quickly, and don't
  spend the operator's attention refining prose the seed replaces.
- **Always run Steps 4–6 fully.** They describe the OPERATOR (name, timezone, style,
  signal topics) — a seed never carries those; they're what keeps the inherited agent
  personal to this user.

After Step 9's confirmation, finish by delegating to the seed import flow: read
`<plugin root>/skills/seed/references/playbooks/import.md` and follow it against the noted
bundle path (dry-run plan → confirm → apply → credential checklist). Don't reimplement
its steps here, and don't answer its confirm for the operator: when that question can't be
asked, ask it in plain text and wait.

---

## Step 2 — The agent's SOUL (character)

Read the bundled template:

```bash
cat "<plugin root>/templates/SOUL.md"
```

The template carries `{{AGENT_NAME}}`. Substitute the Step 1b name into the staged
content before writing, and use that name (not "Oppi") in everything you say to the
user from here on.

Summarize in one sentence: *"Default: Sharp, direct, opinionated. Concise. Calls things out when wrong. Doesn't over-apologize."* Then `AskUserQuestion`:

> **<AGENT_NAME>'s character** — accept the default or refine?
> - Accept (recommended)
> - Refine — describe what's different (e.g., "warmer and more encouraging", "even sharper and less polite")

If **Accept**: stage the template verbatim for writing in Step 7.
If **Refine**: take the redirect, edit the staged SOUL content (light touch — tone language in `## Vibe` and `## Core Truths`, keep structure intact).

---

## Step 3 — The agent's IDENTITY (role)

Read the bundled template:

```bash
cat "<plugin root>/templates/IDENTITY.md"
```

Summarize: *"Default: AI assistant for learning, planning, research, coding."* Then `AskUserQuestion`:

> **<AGENT_NAME>'s primary role for you** (pick one)
> - General-purpose personal assistant (recommended)
> - Coding + technical work focus
> - Research + writing focus
> - Life-management + planning focus
> - Custom — describe in one sentence

Adjust the staged IDENTITY's `## Core Role` to match. Leave `## Operational Pattern` empty (the agent grows it over time).

Resolve the identity tokens from Step 1b: `{{AGENT_NAME}}`, `{{AGENT_EMOJI}}`,
`{{AGENT_COLORS}}`, and `{{AGENT_AVATAR}}`. **When no avatar was staged, delete the whole `![...]({{AGENT_AVATAR}})`
line and the `- **Avatar:**` line** rather than leaving an empty link — the dashboard
takes the first image in the file as the avatar, and a dangling one renders broken.
With the default name, add `- **Nickname:** Ops` under the `- **Name:**` line (the README's
"Oppi, or Ops to its friends"); a renamed agent gets no nickname line.
